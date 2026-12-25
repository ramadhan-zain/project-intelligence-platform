// Sign-up and session data (T-030, FR-1.2). A sign-up without an invitation creates an organization and
// makes the user its owner (OQ-028, OQ-055). Session handling itself is Better Auth's (apps/api/src/auth).
import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import { accounts, authRateLimits, sessions } from "./schema/auth.js";
import { organizationMembers, organizations, users } from "./schema/tenancy.js";
import { type TenantTransaction, withTenant, withUser } from "./tenant.js";
import type { Database } from "./types.js";

/** The e-mail address belongs to an existing user (unique on `lower(email)`). */
export class EmailTakenError extends Error {
  constructor() {
    super("email already registered");
    this.name = "EmailTakenError";
  }
}

export interface NewSignUp {
  name: string;
  email: string;
  /** Hash produced by the auth library (scrypt); stored on the `credential` account. */
  passwordHash: string;
  organizationName: string;
}

export interface CreatedOrganization {
  id: string;
  name: string;
  slug: string;
}

export interface SignUpResult {
  userId: string;
  organization: CreatedOrganization;
}

export interface Membership {
  organization: CreatedOrganization;
  role: string;
  status: string;
}

const SLUG_ATTEMPTS = 5;

/** URL slug of an organization name: lower-case ASCII letters, digits and dashes, at most 48 characters. */
export function slugify(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return slug || "org";
}

/** Postgres unique violation on `constraint`, looked up through Drizzle's wrapping error. */
export function isUniqueViolation(err: unknown, constraint: string): boolean {
  for (let e: unknown = err; typeof e === "object" && e !== null; e = (e as { cause?: unknown }).cause) {
    const pg = e as { code?: string; constraint_name?: string };
    if (pg.code === "23505" && pg.constraint_name === constraint) return true;
  }
  return false;
}

/**
 * Inserts the organization and the owner membership in the open transaction, which must run as that
 * organization (RLS), and audits it (`organization.created`). Without `explicitSlug` the slug comes from the name, and a taken one gets a random
 * suffix; each attempt runs in a savepoint so a conflict does not abort the transaction. A taken
 * `explicitSlug` is not changed: its unique violation is thrown (OQ-078).
 */
export async function insertOrganization(
  tx: TenantTransaction,
  orgId: string,
  userId: string,
  name: string,
  explicitSlug?: string,
): Promise<CreatedOrganization> {
  const base = explicitSlug ?? slugify(name);
  const attempts = explicitSlug === undefined ? SLUG_ATTEMPTS : 1;
  for (let attempt = 0; ; attempt++) {
    const slug = attempt === 0 ? base : `${base.slice(0, 43)}-${randomBytes(2).toString("hex")}`;
    try {
      const org = await tx.transaction(async (sp) => {
        const [row] = await sp
          .insert(organizations)
          .values({ id: orgId, name, slug })
          .returning({ id: organizations.id, name: organizations.name, slug: organizations.slug });
        return row;
      });
      if (!org) throw new Error("organization insert returned no row");
      await tx
        .insert(organizationMembers)
        .values({ organizationId: orgId, userId, role: "owner", status: "active" });
      // Every way an organization comes into being is audited: sign-up, GitHub sign-up, POST (OQ-030).
      await recordAudit(tx, {
        action: "organization.created",
        targetType: "organization",
        targetId: org.id,
        actorId: userId,
        after: { name: org.name, slug: org.slug },
      });
      return org;
    } catch (err) {
      if (attempt + 1 < attempts && isUniqueViolation(err, "organizations_slug_unique")) continue;
      throw err;
    }
  }
}

/**
 * Creates the user, their password account, an organization and the owner membership in one transaction
 * (OQ-055): either all four rows exist afterwards or none. Throws `EmailTakenError` for a taken e-mail.
 */
export async function signUpWithOrganization(db: Database, input: NewSignUp): Promise<SignUpResult> {
  const userId = randomUUID();
  const orgId = randomUUID();
  try {
    return await withTenant(db, { orgId, userId }, async (tx) => {
      await tx.insert(users).values({ id: userId, name: input.name, email: input.email.toLowerCase() });
      await tx.insert(accounts).values({
        userId,
        accountId: userId,
        providerId: "credential",
        password: input.passwordHash,
      });
      const organization = await insertOrganization(tx, orgId, userId, input.organizationName);
      return { userId, organization };
    });
  } catch (err) {
    if (isUniqueViolation(err, "users_email_lower_key")) throw new EmailTakenError();
    throw err;
  }
}

/**
 * Creates an organization owned by an existing user, in one transaction. Used for a GitHub sign-up, whose
 * user row the auth library creates first (OQ-059).
 */
export async function createOrganizationForUser(
  db: Database,
  userId: string,
  organizationName: string,
): Promise<CreatedOrganization> {
  const orgId = randomUUID();
  return withTenant(db, { orgId, userId }, (tx) => insertOrganization(tx, orgId, userId, organizationName));
}

/** The user's memberships in every organization, oldest first (OQ-041). */
export async function listMemberships(db: Database, userId: string): Promise<Membership[]> {
  return withUser(db, userId, (tx) =>
    tx
      .select({
        organization: { id: organizations.id, name: organizations.name, slug: organizations.slug },
        role: organizationMembers.role,
        status: organizationMembers.status,
      })
      .from(organizationMembers)
      .innerJoin(organizations, eq(organizations.id, organizationMembers.organizationId))
      .where(eq(organizationMembers.userId, userId))
      .orderBy(asc(organizationMembers.createdAt)),
  );
}

/** Whether the session still exists and has not expired; sign-out deletes the row (NFR-17, OQ-083). */
export async function isSessionActive(db: Database, sessionId: string): Promise<boolean> {
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), gt(sessions.expiresAt, sql`now()`)));
  return rows.length > 0;
}

/** A user's name, e-mail and picture, for a principal that has no session (an API token, T-062). */
export async function findUserProfile(
  db: Database,
  userId: string,
): Promise<{ id: string; name: string; email: string; image: string | null } | null> {
  const [row] = await db
    .select({ id: users.id, name: users.name, email: users.email, image: users.image })
    .from(users)
    .where(eq(users.id, userId));
  return row ?? null;
}

export interface RateWindow {
  /** Requests counted in the current window, this one included. */
  count: number;
  /** Seconds until the window restarts (at least 1). */
  resetsIn: number;
}

/**
 * Counts one request against `key` in a fixed window shared by every API instance (OQ-058); the window
 * restarts once it has run out.
 */
export async function countAuthRequest(
  db: Database,
  key: string,
  windowSeconds: number,
): Promise<RateWindow> {
  const t = authRateLimits;
  const expired = sql`${t.windowStartedAt} <= now() - make_interval(secs => ${windowSeconds})`;
  const [row] = await db
    .insert(t)
    .values({ key, count: 1, windowStartedAt: sql`now()` })
    .onConflictDoUpdate({
      target: t.key,
      set: {
        count: sql`case when ${expired} then 1 else ${t.count} + 1 end`,
        windowStartedAt: sql`case when ${expired} then now() else ${t.windowStartedAt} end`,
      },
    })
    .returning({
      count: t.count,
      resetsIn: sql<number>`ceil(extract(epoch from ${t.windowStartedAt} + make_interval(secs => ${windowSeconds}) - now()))::int`,
    });
  if (!row) throw new Error("rate limit upsert returned no row");
  return { count: row.count, resetsIn: Math.max(1, row.resetsIn) };
}
