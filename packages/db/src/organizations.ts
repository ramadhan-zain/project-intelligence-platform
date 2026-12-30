// Organization settings and members (T-031, FR-1.1, FR-1.2, R-03, R-04, OQ-067–OQ-069). Every function runs in
// the organization's tenant context and filters on `app.current_org_id()` explicitly: RLS also shows the acting
// user's own memberships and organizations elsewhere (OQ-041). Membership changes are audited (OQ-030).
import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import { insertOrganization, isUniqueViolation } from "./auth.js";
import {
  type MEMBERSHIP_STATUSES,
  organizationMembers,
  organizations,
  projectMembers,
  users,
} from "./schema/tenancy.js";
import { type TenantTransaction, withTenant } from "./tenant.js";
import type { Database } from "./types.js";

export type MemberRole = "owner" | "admin" | "member";
export type MemberStatus = (typeof MEMBERSHIP_STATUSES)[number];

export interface Organization {
  id: string;
  name: string;
  slug: string;
  settings: Record<string, unknown>;
  createdAt: Date;
  version: number;
}

export interface OrganizationPatch {
  name?: string;
  slug?: string;
  /** `settings.time_zone`: a name sets it, null removes it (UTC), undefined keeps it (OQ-183). */
  timeZone?: string | null;
}

export interface Member {
  id: string;
  user: { id: string; name: string; email: string; image: string | null };
  role: MemberRole;
  status: MemberStatus;
  joinedAt: Date;
  /** The only active owner: cannot be demoted, suspended or removed (OQ-067). */
  isLastOwner: boolean;
}

/**
 * Decides, with the organization locked, whether the acting user (`actor`: their membership now, null if none)
 * may change `target`; throws to refuse. Reading the actor under the lock means a concurrent demotion of the
 * actor is seen.
 */
export type AuthorizeMemberChange = (
  target: MemberTarget,
  actor: { role: MemberRole; status: MemberStatus } | null,
) => void;

/** The membership row a change applies to, as seen with its lock held. */
export interface MemberTarget {
  id: string;
  userId: string;
  role: MemberRole;
  status: MemberStatus;
}

export interface MemberPatch {
  role?: MemberRole;
  status?: "active" | "suspended";
}

export type MemberSortField = "name" | "role" | "joined_at";

export interface MemberFilter {
  /** Matches name or e-mail, case-insensitive. */
  q?: string;
  roles?: readonly MemberRole[];
  statuses?: readonly MemberStatus[];
  sort?: { field: MemberSortField; direction: "asc" | "desc" };
  offset?: number;
  limit?: number;
}

/** `If-Match` names another version than the current one; `current` is the record now. */
export class VersionConflictError<T> extends Error {
  constructor(readonly current: T) {
    super("version conflict");
    this.name = "VersionConflictError";
  }
}

/** Another organization already uses the slug (OQ-069). */
export class SlugTakenError extends Error {
  constructor() {
    super("slug is taken");
    this.name = "SlugTakenError";
  }
}

/** The change would leave the organization without an active owner (OQ-067). */
export class LastOwnerError extends Error {
  constructor() {
    super("the last active owner cannot be demoted, suspended or removed");
    this.name = "LastOwnerError";
  }
}

/** The membership is still referenced: task assignee, project manager or API token (OQ-068). */
export class MemberInUseError extends Error {
  constructor() {
    super("member is still referenced");
    this.name = "MemberInUseError";
  }
}

const currentOrg = sql`app.current_org_id()`;
const inCurrentOrg = eq(organizationMembers.organizationId, currentOrg);

const organizationColumns = {
  id: organizations.id,
  name: organizations.name,
  slug: organizations.slug,
  settings: sql<Record<string, unknown>>`${organizations.settings}`,
  createdAt: organizations.createdAt,
  version: organizations.version,
};

/** The current organization, or null if the tenant context names none. */
export async function getOrganization(tx: TenantTransaction): Promise<Organization | null> {
  const [row] = await tx
    .select(organizationColumns)
    .from(organizations)
    .where(eq(organizations.id, currentOrg));
  return row ?? null;
}

export interface NewOrganization {
  name: string;
  /** Taken → `SlugTakenError`. Absent → derived from the name, with a random suffix if taken (OQ-078). */
  slug?: string;
}

/**
 * Creates an organization with `userId` as its active owner, audited (`organization.created`), in one
 * transaction run as the new organization (FR-1.1, T-120). Throws `SlugTakenError` for a taken explicit slug.
 */
export async function createOrganization(
  db: Database,
  userId: string,
  input: NewOrganization,
): Promise<Organization> {
  const orgId = randomUUID();
  try {
    return await withTenant(db, { orgId, userId }, async (tx) => {
      await insertOrganization(tx, orgId, userId, input.name, input.slug);
      const org = await getOrganization(tx);
      if (!org) throw new Error("created organization is not visible");
      return org;
    });
  } catch (err) {
    if (input.slug !== undefined && isUniqueViolation(err, "organizations_slug_unique")) {
      throw new SlugTakenError();
    }
    throw err;
  }
}

/**
 * Renames the current organization, changes its slug or its `settings.time_zone` (other settings keys kept) if
 * `expectedVersion` is current; bumps the version. A patch that changes nothing writes nothing. Throws
 * `VersionConflictError` or `SlugTakenError`.
 */
export async function updateOrganization(
  tx: TenantTransaction,
  expectedVersion: number,
  patch: OrganizationPatch,
): Promise<Organization | null> {
  const [current] = await tx
    .select(organizationColumns)
    .from(organizations)
    .where(eq(organizations.id, currentOrg))
    .for("update");
  if (!current) return null;
  if (current.version !== expectedVersion) throw new VersionConflictError(current);

  const changes: { name?: string; slug?: string; settings?: Record<string, unknown> } = {};
  if (patch.name !== undefined && patch.name !== current.name) changes.name = patch.name;
  if (patch.slug !== undefined && patch.slug !== current.slug) changes.slug = patch.slug;
  if (patch.timeZone !== undefined && patch.timeZone !== (current.settings.time_zone ?? null)) {
    const { time_zone: _, ...rest } = current.settings;
    changes.settings = patch.timeZone === null ? rest : { ...rest, time_zone: patch.timeZone };
  }
  if (Object.keys(changes).length === 0) return current;

  try {
    const [updated] = await tx.transaction((sp) =>
      sp
        .update(organizations)
        .set({ ...changes, version: current.version + 1 })
        .where(eq(organizations.id, currentOrg))
        .returning(organizationColumns),
    );
    if (!updated) throw new Error("organization update returned no row");
    return updated;
  } catch (err) {
    if (isUniqueViolation(err, "organizations_slug_unique")) throw new SlugTakenError();
    throw err;
  }
}

const activeOwnerCount = sql<number>`(select count(*) from organization_members o
  where o.organization_id = app.current_org_id() and o.role = 'owner' and o.status = 'active')::int`;

const memberColumns = {
  id: organizationMembers.id,
  user: { id: users.id, name: users.name, email: users.email, image: users.image },
  role: sql<MemberRole>`${organizationMembers.role}`,
  status: sql<MemberStatus>`${organizationMembers.status}`,
  joinedAt: organizationMembers.createdAt,
  isLastOwner: sql<boolean>`(${organizationMembers.role} = 'owner' and ${organizationMembers.status} = 'active'
    and ${activeOwnerCount} = 1)`,
};

/** Owner first, then admin, then member. */
const roleRank = sql`case ${organizationMembers.role} when 'owner' then 0 when 'admin' then 1 else 2 end`;

const SORT_COLUMNS: Record<MemberSortField, SQL> = {
  name: sql`lower(${users.name})`,
  role: roleRank,
  joined_at: sql`${organizationMembers.createdAt}`,
};

function memberWhere(filter: MemberFilter): SQL | undefined {
  const conditions: (SQL | undefined)[] = [inCurrentOrg];
  if (filter.q) {
    const pattern = `%${filter.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    conditions.push(or(sql`${users.name} ilike ${pattern}`, sql`${users.email} ilike ${pattern}`));
  }
  if (filter.roles?.length) conditions.push(inArray(organizationMembers.role, [...filter.roles]));
  if (filter.statuses?.length) conditions.push(inArray(organizationMembers.status, [...filter.statuses]));
  return and(...conditions);
}

/** One page of the current organization's members and the number matching the filter (R-04). */
export async function listMembers(
  tx: TenantTransaction,
  filter: MemberFilter = {},
): Promise<{ items: Member[]; total: number }> {
  const where = memberWhere(filter);
  const { field, direction } = filter.sort ?? { field: "name", direction: "asc" };
  const order = direction === "asc" ? asc : desc;
  const items = await tx
    .select(memberColumns)
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(where)
    .orderBy(order(SORT_COLUMNS[field]), order(organizationMembers.id))
    .offset(filter.offset ?? 0)
    .limit(filter.limit ?? 50);
  const [counted] = await tx
    .select({ total: count() })
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(where);
  return { items, total: counted?.total ?? 0 };
}

/** One member of the current organization, or null. */
export async function getMember(tx: TenantTransaction, id: string): Promise<Member | null> {
  const [row] = await tx
    .select(memberColumns)
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(and(inCurrentOrg, eq(organizationMembers.id, id)));
  return row ?? null;
}

/**
 * Locks the organization row, so membership changes in one organization run one at a time and the last-owner
 * check cannot race (two owners demoting each other). `no key update` does not block foreign-key checks.
 */
async function lockOrganization(tx: TenantTransaction): Promise<void> {
  await tx
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.id, currentOrg))
    .for("no key update");
}

async function lockMember(tx: TenantTransaction, id: string): Promise<MemberTarget | null> {
  const [row] = await tx
    .select({
      id: organizationMembers.id,
      userId: organizationMembers.userId,
      role: sql<MemberRole>`${organizationMembers.role}`,
      status: sql<MemberStatus>`${organizationMembers.status}`,
    })
    .from(organizationMembers)
    .where(and(inCurrentOrg, eq(organizationMembers.id, id)))
    .for("update");
  return row ?? null;
}

/** The acting user's membership in the current organization, read under the organization lock. */
async function actingMember(tx: TenantTransaction) {
  const [row] = await tx
    .select({
      role: sql<MemberRole>`${organizationMembers.role}`,
      status: sql<MemberStatus>`${organizationMembers.status}`,
    })
    .from(organizationMembers)
    .where(and(inCurrentOrg, eq(organizationMembers.userId, sql`app.current_user_id()`)));
  return row ?? null;
}

/** Refuses a change that takes away the organization's last active owner (OQ-067). */
async function assertNotLastOwner(tx: TenantTransaction, target: MemberTarget): Promise<void> {
  if (target.role !== "owner" || target.status !== "active") return;
  const [row] = await tx
    .select({ n: count() })
    .from(organizationMembers)
    .where(
      and(inCurrentOrg, eq(organizationMembers.role, "owner"), eq(organizationMembers.status, "active")),
    );
  if ((row?.n ?? 0) <= 1) throw new LastOwnerError();
}

/**
 * Changes a member's role or status and audits each change (OQ-030). `authorize` sees the locked row and the
 * actor's membership, and throws to refuse (OQ-067). Null if the member is not in the current organization. Throws `LastOwnerError`.
 */
export async function updateMember(
  tx: TenantTransaction,
  id: string,
  patch: MemberPatch,
  authorize: AuthorizeMemberChange = () => {},
): Promise<Member | null> {
  await lockOrganization(tx);
  const target = await lockMember(tx, id);
  if (!target) return null;
  authorize(target, await actingMember(tx));

  const role = patch.role !== undefined && patch.role !== target.role ? patch.role : undefined;
  const status = patch.status !== undefined && patch.status !== target.status ? patch.status : undefined;
  if (role === undefined && status === undefined) return getMember(tx, id);
  const losesOwner =
    (role !== undefined && role !== "owner") || (status !== undefined && status !== "active");
  if (losesOwner) await assertNotLastOwner(tx, target);

  await tx
    .update(organizationMembers)
    .set({ ...(role ? { role } : {}), ...(status ? { status } : {}) })
    .where(and(inCurrentOrg, eq(organizationMembers.id, id)));
  const audit = { targetType: "organization_member", targetId: id };
  if (role) {
    await recordAudit(tx, {
      ...audit,
      action: "member.role_changed",
      before: { user_id: target.userId, role: target.role },
      after: { user_id: target.userId, role },
    });
  }
  if (status) {
    await recordAudit(tx, {
      ...audit,
      action: status === "suspended" ? "member.suspended" : "member.reactivated",
      before: { user_id: target.userId, status: target.status },
      after: { user_id: target.userId, status },
    });
  }
  return getMember(tx, id);
}

/** Postgres foreign-key violation, looked up through Drizzle's wrapping error. */
function isForeignKeyViolation(err: unknown): boolean {
  for (let e: unknown = err; typeof e === "object" && e !== null; e = (e as { cause?: unknown }).cause) {
    if ((e as { code?: string }).code === "23503") return true;
  }
  return false;
}

/**
 * Removes a member and their project memberships in the organization, and audits it (OQ-068). `authorize` as in
 * `updateMember`. False if the member is not in the current organization. Throws `LastOwnerError` or
 * `MemberInUseError` (the caller's transaction is then aborted).
 */
export async function removeMember(
  tx: TenantTransaction,
  id: string,
  authorize: AuthorizeMemberChange = () => {},
): Promise<boolean> {
  await lockOrganization(tx);
  const target = await lockMember(tx, id);
  if (!target) return false;
  authorize(target, await actingMember(tx));
  await assertNotLastOwner(tx, target);

  try {
    await tx
      .delete(projectMembers)
      .where(and(eq(projectMembers.organizationId, currentOrg), eq(projectMembers.userId, target.userId)));
    await tx.delete(organizationMembers).where(and(inCurrentOrg, eq(organizationMembers.id, id)));
  } catch (err) {
    if (isForeignKeyViolation(err)) throw new MemberInUseError();
    throw err;
  }
  await recordAudit(tx, {
    action: "member.removed",
    targetType: "organization_member",
    targetId: id,
    before: { user_id: target.userId, role: target.role, status: target.status },
    after: null,
  });
  return true;
}
