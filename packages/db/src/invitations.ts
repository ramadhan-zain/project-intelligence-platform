// Organization invitations (T-119, FR-1.2, OQ-028, OQ-055, OQ-061–OQ-064). Admin operations run in the
// organization's tenant context; a link is resolved first through `app.find_invitation`, which is the only way
// past RLS before the organization is known. Create, resend, revoke and accept are audited (OQ-030).

import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import { EmailTakenError, isUniqueViolation } from "./auth.js";
import { generateToken, type Secret, tokenHashFor } from "./crypto.js";
import { accounts } from "./schema/auth.js";
import { invitations } from "./schema/invitations.js";
import { organizationMembers, organizations, users } from "./schema/tenancy.js";
import { type TenantTransaction, withTenant } from "./tenant.js";
import type { Database } from "./types.js";

/** How long a link stays valid from sending or resending (OQ-061). */
export const INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
/** Most invitations one list returns (R-02). */
export const INVITATION_LIST_LIMIT = 100;

export type InvitationState = "pending" | "accepted" | "declined" | "revoked" | "expired";
export type InvitationRole = "owner" | "admin" | "member";

/** The e-mail already belongs to a member of the organization (OQ-063). */
export class AlreadyMemberError extends Error {
  constructor() {
    super("already a member of the organization");
    this.name = "AlreadyMemberError";
  }
}

/** A pending, unexpired invitation to the same e-mail exists; resend it instead (OQ-063). */
export class InvitationExistsError extends Error {
  constructor() {
    super("a pending invitation for this e-mail exists");
    this.name = "InvitationExistsError";
  }
}

/** The invitation can no longer be used or changed (OQ-064). */
export class InvitationUnavailableError extends Error {
  constructor(readonly state: InvitationState) {
    super(`invitation is ${state}`);
    this.name = "InvitationUnavailableError";
  }
}

/** The account answering the invitation has another e-mail than the invited one (OQ-064). */
export class EmailMismatchError extends Error {
  constructor() {
    super("invitation is for another e-mail");
    this.name = "EmailMismatchError";
  }
}

export interface Invitation {
  id: string;
  email: string;
  role: InvitationRole;
  state: InvitationState;
  invitedBy: { name: string } | null;
  sentAt: Date;
  expiresAt: Date;
}

/** What the person holding the link sees (S-03). */
export interface InvitationPreview {
  id: string;
  organization: { id: string; name: string; slug: string };
  invitedBy: { name: string } | null;
  email: string;
  role: InvitationRole;
  state: InvitationState;
  expiresAt: Date;
}

export interface IssuedInvitation {
  invitation: Invitation;
  /** Goes into the link once; only its hash is stored. */
  token: Secret;
}

/** `pending` past its expiry reads as `expired`. */
const state = sql<InvitationState>`case when ${invitations.status} = 'pending' and ${invitations.expiresAt} <= now() then 'expired' else ${invitations.status} end`;

const invitationColumns = {
  id: invitations.id,
  email: invitations.email,
  role: sql<InvitationRole>`${invitations.role}`,
  state,
  inviterName: users.name,
  sentAt: invitations.sentAt,
  expiresAt: invitations.expiresAt,
};

type InvitationRow = {
  id: string;
  email: string;
  role: InvitationRole;
  state: InvitationState;
  inviterName: string | null;
  sentAt: Date;
  expiresAt: Date;
};

function toInvitation({ inviterName, ...row }: InvitationRow): Invitation {
  return { ...row, invitedBy: inviterName === null ? null : { name: inviterName } };
}

function expiryFromNow(): Date {
  return new Date(Date.now() + INVITATION_LIFETIME_MS);
}

async function readInvitation(tx: TenantTransaction, id: string): Promise<Invitation | null> {
  const [row] = await tx
    .select(invitationColumns)
    .from(invitations)
    .leftJoin(users, eq(users.id, invitations.invitedBy))
    .where(eq(invitations.id, id));
  return row ? toInvitation(row) : null;
}

/**
 * True if a user with this e-mail is a member (any status) of the current organization. Filters on the
 * organization explicitly: RLS also shows the acting user's own memberships elsewhere (OQ-041).
 */
async function isMember(tx: TenantTransaction, email: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: organizationMembers.id })
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(
      and(
        eq(organizationMembers.organizationId, sql`app.current_org_id()`),
        sql`lower(${users.email}) = ${email.toLowerCase()}`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

export interface NewInvitation {
  email: string;
  role: InvitationRole;
  invitedBy: string;
}

/**
 * Invites an e-mail to the current organization. Throws `AlreadyMemberError` or `InvitationExistsError`
 * (OQ-063); a pending invitation to the same e-mail that has expired is marked `expired` and replaced.
 */
export async function createInvitation(
  tx: TenantTransaction,
  input: NewInvitation,
): Promise<IssuedInvitation> {
  const email = input.email.toLowerCase();
  if (await isMember(tx, email)) throw new AlreadyMemberError();
  await tx
    .update(invitations)
    .set({ status: "expired" })
    .where(
      and(
        eq(invitations.email, email),
        eq(invitations.status, "pending"),
        sql`${invitations.expiresAt} <= now()`,
      ),
    );
  const { token, hash } = generateToken("invitation");
  let id: string;
  try {
    const [row] = await tx.transaction((sp) =>
      sp
        .insert(invitations)
        .values({
          organizationId: sql`app.current_org_id()`,
          email,
          role: input.role,
          tokenHash: hash,
          invitedBy: input.invitedBy,
          expiresAt: expiryFromNow(),
        })
        .returning({ id: invitations.id }),
    );
    if (!row) throw new Error("invitation insert returned no row");
    id = row.id;
  } catch (err) {
    if (isUniqueViolation(err, "invitations_pending_email_key")) throw new InvitationExistsError();
    throw err;
  }
  const invitation = await readInvitation(tx, id);
  if (!invitation) throw new Error("invitation not readable after insert");
  await recordAudit(tx, {
    action: "invitation.created",
    targetType: "invitation",
    targetId: id,
    after: { email, role: input.role, expires_at: invitation.expiresAt.toISOString() },
  });
  return { invitation, token };
}

/** Invitations of the current organization, newest first, optionally in some states only (R-02). */
export async function listInvitations(
  tx: TenantTransaction,
  filter: { states?: readonly InvitationState[] } = {},
): Promise<Invitation[]> {
  const states = filter.states?.length ? filter.states : undefined;
  const rows = await tx
    .select(invitationColumns)
    .from(invitations)
    .leftJoin(users, eq(users.id, invitations.invitedBy))
    .where(states ? inArray(state, [...states]) : undefined)
    .orderBy(desc(invitations.sentAt), desc(invitations.id))
    .limit(INVITATION_LIST_LIMIT);
  return rows.map(toInvitation);
}

/** Locks the invitation row for the rest of the transaction; null if it is not in the current organization. */
async function lockInvitation(tx: TenantTransaction, id: string) {
  const [row] = await tx
    .select({ id: invitations.id, email: invitations.email, role: invitations.role, state })
    .from(invitations)
    .where(eq(invitations.id, id))
    .for("update");
  return row ? { ...row, role: row.role as InvitationRole } : undefined;
}

/**
 * Sends a pending invitation again, expired or not: a new token and a new expiry, so the previous link stops
 * working (OQ-061). Null if not found; `InvitationUnavailableError` once it was answered or revoked.
 */
export async function resendInvitation(tx: TenantTransaction, id: string): Promise<IssuedInvitation | null> {
  const row = await lockInvitation(tx, id);
  if (!row) return null;
  if (row.state !== "pending" && row.state !== "expired") throw new InvitationUnavailableError(row.state);
  // A stored `expired` was replaced by a newer invitation; only a pending row can be resent.
  const { token, hash } = generateToken("invitation");
  const updated = await tx
    .update(invitations)
    .set({ tokenHash: hash, sentAt: sql`now()`, expiresAt: expiryFromNow() })
    .where(and(eq(invitations.id, id), eq(invitations.status, "pending")))
    .returning({ id: invitations.id });
  if (!updated.length) throw new InvitationUnavailableError("expired");
  const invitation = await readInvitation(tx, id);
  if (!invitation) throw new Error("invitation not readable after resend");
  await recordAudit(tx, {
    action: "invitation.resent",
    targetType: "invitation",
    targetId: id,
    before: { email: row.email, role: row.role, state: row.state },
    after: {
      email: row.email,
      role: row.role,
      state: "pending",
      expires_at: invitation.expiresAt.toISOString(),
    },
  });
  return { invitation, token };
}

/** Revokes a pending invitation (expired or not). False if not found; `InvitationUnavailableError` if answered. */
export async function revokeInvitation(tx: TenantTransaction, id: string): Promise<boolean> {
  const row = await lockInvitation(tx, id);
  if (!row) return false;
  const updated = await tx
    .update(invitations)
    .set({ status: "revoked", respondedAt: sql`now()` })
    .where(and(eq(invitations.id, id), eq(invitations.status, "pending")))
    .returning({ id: invitations.id });
  if (!updated.length) throw new InvitationUnavailableError(row.state);
  await recordAudit(tx, {
    action: "invitation.revoked",
    targetType: "invitation",
    targetId: id,
    before: { email: row.email, role: row.role, state: row.state },
    after: { email: row.email, role: row.role, state: "revoked" },
  });
  return true;
}

/** The invitation and organization a link belongs to, or null if malformed or unknown. Any state. */
export async function findInvitation(
  db: Database,
  token: string,
): Promise<{ invitationId: string; organizationId: string } | null> {
  const hash = tokenHashFor("invitation", token);
  if (!hash) return null;
  const rows = await db.execute(sql`select * from app.find_invitation(${hash})`);
  const row = rows[0] as { invitation_id: string; organization_id: string } | undefined;
  return row ? { invitationId: row.invitation_id, organizationId: row.organization_id } : null;
}

/** What the link shows (S-03), or null if the token is unknown. */
export async function previewInvitation(db: Database, token: string): Promise<InvitationPreview | null> {
  const found = await findInvitation(db, token);
  if (!found) return null;
  return withTenant(db, { orgId: found.organizationId }, async (tx) => {
    const [row] = await tx
      .select({
        id: invitations.id,
        organization: { id: organizations.id, name: organizations.name, slug: organizations.slug },
        inviterName: users.name,
        email: invitations.email,
        role: sql<InvitationRole>`${invitations.role}`,
        state,
        expiresAt: invitations.expiresAt,
      })
      .from(invitations)
      .innerJoin(organizations, eq(organizations.id, invitations.organizationId))
      .leftJoin(users, eq(users.id, invitations.invitedBy))
      .where(eq(invitations.id, found.invitationId));
    if (!row) return null;
    const { inviterName, ...rest } = row;
    return { ...rest, invitedBy: inviterName === null ? null : { name: inviterName } };
  });
}

/**
 * Locks a pending, unexpired invitation for the open transaction (which runs as its organization) and checks
 * the e-mail. Throws `InvitationUnavailableError` or `EmailMismatchError`.
 */
export async function claimInvitation(
  tx: TenantTransaction,
  invitationId: string,
  email: string,
): Promise<{ role: InvitationRole }> {
  const row = await lockInvitation(tx, invitationId);
  if (!row) throw new InvitationUnavailableError("revoked");
  if (row.state !== "pending") throw new InvitationUnavailableError(row.state);
  if (row.email !== email.toLowerCase()) throw new EmailMismatchError();
  return { role: row.role };
}

/**
 * Marks a claimed invitation accepted, adds the user as an active member with its role (FR-1.2) and audits it
 * with the user as actor.
 */
export async function completeInvitation(
  tx: TenantTransaction,
  invitationId: string,
  userId: string,
  role: InvitationRole,
): Promise<void> {
  const [member] = await tx
    .insert(organizationMembers)
    .values({ organizationId: sql`app.current_org_id()`, userId, role, status: "active" })
    .returning({ id: organizationMembers.id });
  const [accepted] = await tx
    .update(invitations)
    .set({ status: "accepted", respondedAt: sql`now()` })
    .where(eq(invitations.id, invitationId))
    .returning({ email: invitations.email });
  await recordAudit(tx, {
    action: "invitation.accepted",
    targetType: "invitation",
    targetId: invitationId,
    actorId: userId,
    before: { email: accepted?.email, role, state: "pending" },
    after: { email: accepted?.email, role, state: "accepted", user_id: userId, member_id: member?.id },
  });
  // An accepted invitation proves the e-mail (OQ-060).
  await tx.update(users).set({ emailVerified: true }).where(eq(users.id, userId));
}

/**
 * The signed-in user accepts the invitation of `token`: they join its organization only, as an active member
 * (OQ-055). Null if the token is unknown; throws `InvitationUnavailableError`, `EmailMismatchError` or
 * `AlreadyMemberError`.
 */
export async function acceptInvitation(
  db: Database,
  token: string,
  user: { id: string; email: string },
): Promise<{ organizationId: string } | null> {
  const found = await findInvitation(db, token);
  if (!found) return null;
  return withTenant(db, { orgId: found.organizationId, userId: user.id }, async (tx) => {
    const { role } = await claimInvitation(tx, found.invitationId, user.email);
    if (await isMember(tx, user.email)) throw new AlreadyMemberError();
    await completeInvitation(tx, found.invitationId, user.id, role);
    return { organizationId: found.organizationId };
  });
}

/** The holder of the link declines it. Null if the token is unknown; throws `InvitationUnavailableError`. */
export async function declineInvitation(db: Database, token: string): Promise<true | null> {
  const found = await findInvitation(db, token);
  if (!found) return null;
  return withTenant(db, { orgId: found.organizationId }, async (tx) => {
    const row = await lockInvitation(tx, found.invitationId);
    if (!row) return null;
    if (row.state !== "pending") throw new InvitationUnavailableError(row.state);
    await tx
      .update(invitations)
      .set({ status: "declined", respondedAt: sql`now()` })
      .where(eq(invitations.id, found.invitationId));
    return true as const;
  });
}

export interface InvitedSignUp {
  name: string;
  email: string;
  /** Hash produced by the auth library (scrypt); stored on the `credential` account. */
  passwordHash: string;
  invitationToken: string;
}

/**
 * Creates the user and their password account and accepts the invitation, in one transaction: the user joins
 * the inviting organization and none is created (OQ-055). The e-mail must be the invited one and counts as
 * verified (OQ-060). Null if the token is unknown; throws `InvitationUnavailableError`, `EmailMismatchError` or
 * `EmailTakenError`.
 */
export async function signUpWithInvitation(
  db: Database,
  input: InvitedSignUp,
): Promise<{ userId: string; organizationId: string } | null> {
  const found = await findInvitation(db, input.invitationToken);
  if (!found) return null;
  const userId = randomUUID();
  const email = input.email.toLowerCase();
  try {
    return await withTenant(db, { orgId: found.organizationId, userId }, async (tx) => {
      const { role } = await claimInvitation(tx, found.invitationId, email);
      await tx.insert(users).values({ id: userId, name: input.name, email });
      await tx.insert(accounts).values({
        userId,
        accountId: userId,
        providerId: "credential",
        password: input.passwordHash,
      });
      await completeInvitation(tx, found.invitationId, userId, role);
      return { userId, organizationId: found.organizationId };
    });
  } catch (err) {
    if (isUniqueViolation(err, "users_email_lower_key")) throw new EmailTakenError();
    throw err;
  }
}
