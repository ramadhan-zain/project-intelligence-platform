// Projects and project members (T-032, FR-1.3, FR-1.4, R-05–R-07, OQ-070–OQ-074). Every function but
// `findProjectOrganization` runs in the project's organization's tenant context and filters on
// `app.current_org_id()` explicitly. Every change is audited in its own transaction (OQ-030).
import { isDeepStrictEqual } from "node:util";
import { and, asc, count, desc, eq, inArray, ne, or, type SQL, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import { isUniqueViolation } from "./auth.js";
import { VersionConflictError } from "./organizations.js";
import {
  organizationMembers,
  type PROJECT_ROLES,
  type PROJECT_STATUSES,
  type PROJECT_VISIBILITIES,
  projectMembers,
  projects,
  users,
} from "./schema/tenancy.js";
import { type TenantTransaction, withUser } from "./tenant.js";
import type { Database } from "./types.js";

export type ProjectRole = (typeof PROJECT_ROLES)[number];
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export type ProjectVisibility = (typeof PROJECT_VISIBILITIES)[number];

export interface Project {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  status: ProjectStatus;
  visibility: ProjectVisibility;
  projectManager: { id: string; name: string } | null;
  /** `YYYY-MM-DD`. */
  startDate: string | null;
  targetDate: string | null;
  /** The acting user's project role, if they have one. */
  myRole: ProjectRole | null;
  repositoryCount: number;
  /** `open`: any status but done and cancelled (OQ-074). */
  taskCounts: { open: number; blocked: number };
  /** Per-project options, e.g. `progress_rule` (OQ-108). */
  settings: Record<string, unknown>;
  /** Task counts per status and priority, what the progress rule reads (T-117). */
  progressCounts: { status: string; priority: string | null; n: number }[];
  /** The latest event of the project, else its last change (OQ-074). */
  lastActivityAt: Date;
  createdAt: Date;
  version: number;
}

export interface NewProject {
  name: string;
  description?: string | null;
  status?: ProjectStatus;
  visibility?: ProjectVisibility;
  /** A user id; must be an active member of the organization (OQ-071). */
  projectManagerId?: string | null;
  startDate?: string | null;
  targetDate?: string | null;
}

export type ProjectPatch = Partial<NewProject> & {
  /** Replaces the whole settings object (T-117). */
  settings?: Record<string, unknown>;
};

export type ProjectSortField = "last_activity_at" | "name" | "target_date";

export interface ProjectFilter {
  /** Owner or admin: every project of the organization; else only those `visibility = organization` or theirs. */
  seesAll: boolean;
  /** Matches the name, case-insensitive. */
  q?: string;
  /** Absent or empty: every status but `archived`. */
  statuses?: readonly ProjectStatus[];
  /** Only projects the acting user is a project member of. */
  mine?: boolean;
  sort?: { field: ProjectSortField; direction: "asc" | "desc" };
  offset?: number;
  limit?: number;
}

export interface ProjectMember {
  id: string;
  user: { id: string; name: string; email: string; image: string | null };
  role: ProjectRole;
  /** Stored and shown; no rule reads it (OQ-054, OQ-073). */
  permissions: string[];
  addedAt: Date;
}

export interface ProjectMemberFilter {
  /** Matches name or e-mail, case-insensitive. */
  q?: string;
  roles?: readonly ProjectRole[];
  offset?: number;
  limit?: number;
}

/** The user is not an active member of the organization; `field` names the request field (OQ-071, OQ-072). */
export class NotOrganizationMemberError extends Error {
  constructor(readonly field: "project_manager_id" | "user_id") {
    super("not an active member of the organization");
    this.name = "NotOrganizationMemberError";
  }
}

/** The user is a member of the project already (OQ-072). */
export class AlreadyProjectMemberError extends Error {
  constructor() {
    super("already a member of the project");
    this.name = "AlreadyProjectMemberError";
  }
}

/** The target date would fall before the start date. */
export class ProjectDatesError extends Error {
  constructor() {
    super("target_date is before start_date");
    this.name = "ProjectDatesError";
  }
}

const currentOrg = sql`app.current_org_id()`;
const inCurrentOrg = eq(projects.organizationId, currentOrg);

const isMine = sql`exists (select 1 from project_members pm
  where pm.project_id = ${projects.id} and pm.user_id = app.current_user_id())`;

const lastActivityAt = sql<Date>`coalesce(
  (select max(e.occurred_at) from project_events e where e.project_id = ${projects.id}), ${projects.updatedAt})`;

const projectColumns = {
  id: projects.id,
  organizationId: projects.organizationId,
  name: projects.name,
  description: projects.description,
  status: sql<ProjectStatus>`${projects.status}`,
  visibility: sql<ProjectVisibility>`${projects.visibility}`,
  projectManager: { id: users.id, name: users.name },
  startDate: projects.startDate,
  targetDate: projects.targetDate,
  myRole: sql<ProjectRole | null>`(select pm.role from project_members pm
    where pm.project_id = ${projects.id} and pm.user_id = app.current_user_id())`,
  repositoryCount: sql<number>`(select count(*) from repositories r where r.project_id = ${projects.id} and r.removed_at is null)::int`,
  taskCounts: {
    open: sql<number>`(select count(*) from tasks t
      where t.project_id = ${projects.id} and t.status not in ('done', 'cancelled'))::int`,
    blocked: sql<number>`(select count(*) from tasks t
      where t.project_id = ${projects.id} and t.status = 'blocked')::int`,
  },
  settings: sql<Record<string, unknown>>`${projects.settings}`,
  progressCounts: sql<{ status: string; priority: string | null; n: number }[]>`coalesce((
    select json_agg(json_build_object('status', c.status, 'priority', c.priority, 'n', c.n))
    from (select t.status, t.priority, count(*)::int as n from tasks t
          where t.project_id = ${projects.id} group by t.status, t.priority) c), '[]'::json)`,
  lastActivityAt: lastActivityAt.mapWith(projects.updatedAt),
  createdAt: projects.createdAt,
  version: projects.version,
};

const SORT_COLUMNS: Record<ProjectSortField, SQL> = {
  last_activity_at: lastActivityAt,
  name: sql`lower(${projects.name})`,
  target_date: sql`${projects.targetDate}`,
};

function escapeLike(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

function projectWhere(filter: ProjectFilter): SQL | undefined {
  const conditions: (SQL | undefined)[] = [inCurrentOrg];
  conditions.push(
    filter.statuses?.length
      ? inArray(projects.status, [...filter.statuses])
      : ne(projects.status, "archived"),
  );
  if (filter.q) conditions.push(sql`${projects.name} ilike ${escapeLike(filter.q)}`);
  if (filter.mine) conditions.push(isMine);
  if (!filter.seesAll) conditions.push(or(eq(projects.visibility, "organization"), isMine));
  return and(...conditions);
}

/**
 * The organization of a project, as the signed-in user sees it: null unless they are an active member of that
 * organization (OQ-070). The only lookup of a project before its organization is known.
 */
export async function findProjectOrganization(
  db: Database,
  userId: string,
  projectId: string,
): Promise<string | null> {
  const rows = await withUser(db, userId, (tx) =>
    tx.execute(sql`select app.find_project_organization(${projectId}) as organization_id`),
  );
  const row = rows[0] as { organization_id: string | null } | undefined;
  return row?.organization_id ?? null;
}

/** One page of the current organization's projects the filter lets the acting user see, and their number. */
export async function listProjects(
  tx: TenantTransaction,
  filter: ProjectFilter,
): Promise<{ items: Project[]; total: number }> {
  const where = projectWhere(filter);
  const { field, direction } = filter.sort ?? { field: "last_activity_at", direction: "desc" };
  const items = await tx
    .select(projectColumns)
    .from(projects)
    .leftJoin(users, eq(users.id, projects.projectManagerId))
    .where(where)
    .orderBy(
      sql`${SORT_COLUMNS[field]} ${sql.raw(direction)} nulls last`,
      (direction === "asc" ? asc : desc)(projects.id),
    )
    .offset(filter.offset ?? 0)
    .limit(filter.limit ?? 50);
  const [counted] = await tx.select({ total: count() }).from(projects).where(where);
  return { items, total: counted?.total ?? 0 };
}

/** One project of the current organization, or null. */
export async function getProject(tx: TenantTransaction, id: string): Promise<Project | null> {
  const [row] = await tx
    .select(projectColumns)
    .from(projects)
    .leftJoin(users, eq(users.id, projects.projectManagerId))
    .where(and(inCurrentOrg, eq(projects.id, id)));
  return row ?? null;
}

/** Throws `NotOrganizationMemberError` unless `userId` is an active member of the current organization. */
async function assertActiveMember(
  tx: TenantTransaction,
  userId: string,
  field: NotOrganizationMemberError["field"],
): Promise<void> {
  const [row] = await tx
    .select({ id: organizationMembers.id })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.organizationId, currentOrg),
        eq(organizationMembers.userId, userId),
        eq(organizationMembers.status, "active"),
      ),
    );
  if (!row) throw new NotOrganizationMemberError(field);
}

/** The FR-1.3 fields as the audit log records them. */
function auditFields(p: ProjectPatch) {
  const out: Record<string, unknown> = {};
  if (p.name !== undefined) out.name = p.name;
  if (p.description !== undefined) out.description = p.description;
  if (p.status !== undefined) out.status = p.status;
  if (p.visibility !== undefined) out.visibility = p.visibility;
  if (p.projectManagerId !== undefined) out.project_manager_id = p.projectManagerId;
  if (p.startDate !== undefined) out.start_date = p.startDate;
  if (p.targetDate !== undefined) out.target_date = p.targetDate;
  if (p.settings !== undefined) out.settings = p.settings;
  return out;
}

/**
 * Creates a project in the current organization and audits it. Throws `NotOrganizationMemberError` for a
 * project manager who is not an active member, `ProjectDatesError` for dates out of order.
 */
export async function createProject(tx: TenantTransaction, input: NewProject): Promise<Project> {
  if (input.projectManagerId) await assertActiveMember(tx, input.projectManagerId, "project_manager_id");
  if (input.startDate && input.targetDate && input.targetDate < input.startDate)
    throw new ProjectDatesError();
  const values = {
    name: input.name,
    description: input.description ?? null,
    status: input.status ?? "planned",
    visibility: input.visibility ?? "organization",
    projectManagerId: input.projectManagerId ?? null,
    startDate: input.startDate ?? null,
    targetDate: input.targetDate ?? null,
  };
  const [row] = await tx
    .insert(projects)
    .values({ organizationId: currentOrg, ...values })
    .returning({ id: projects.id });
  if (!row) throw new Error("project insert returned no row");
  await recordAudit(tx, {
    action: "project.created",
    targetType: "project",
    targetId: row.id,
    projectId: row.id,
    after: auditFields(values),
  });
  return (await getProject(tx, row.id)) as Project;
}

/**
 * Changes project fields if `expectedVersion` is current, bumps the version and audits the fields that changed.
 * A patch that changes nothing writes nothing. Null if the project is not in the current organization. Throws
 * `VersionConflictError`, `NotOrganizationMemberError` or `ProjectDatesError`.
 */
export async function updateProject(
  tx: TenantTransaction,
  id: string,
  expectedVersion: number,
  patch: ProjectPatch,
): Promise<Project | null> {
  const [locked] = await tx
    .select({
      name: projects.name,
      description: projects.description,
      status: sql<ProjectStatus>`${projects.status}`,
      visibility: sql<ProjectVisibility>`${projects.visibility}`,
      projectManagerId: projects.projectManagerId,
      startDate: projects.startDate,
      targetDate: projects.targetDate,
      settings: sql<Record<string, unknown>>`${projects.settings}`,
      version: projects.version,
    })
    .from(projects)
    .where(and(inCurrentOrg, eq(projects.id, id)))
    .for("update");
  if (!locked) return null;
  if (locked.version !== expectedVersion) throw new VersionConflictError(await getProject(tx, id));

  const before: ProjectPatch = {};
  const after: ProjectPatch = {};
  for (const key of Object.keys(patch) as (keyof ProjectPatch)[]) {
    const value = patch[key];
    if (value === undefined || isDeepStrictEqual(value, locked[key])) continue;
    Object.assign(before, { [key]: locked[key] });
    Object.assign(after, { [key]: value });
  }
  if (Object.keys(after).length === 0) return getProject(tx, id);

  if (after.projectManagerId) await assertActiveMember(tx, after.projectManagerId, "project_manager_id");
  const startDate = after.startDate !== undefined ? after.startDate : locked.startDate;
  const targetDate = after.targetDate !== undefined ? after.targetDate : locked.targetDate;
  if (startDate && targetDate && targetDate < startDate) throw new ProjectDatesError();

  await tx
    .update(projects)
    .set({ ...after, version: locked.version + 1 })
    .where(and(inCurrentOrg, eq(projects.id, id)));
  await recordAudit(tx, {
    action: "project.updated",
    targetType: "project",
    targetId: id,
    projectId: id,
    before: auditFields(before),
    after: auditFields(after),
  });
  return getProject(tx, id);
}

const memberColumns = {
  id: projectMembers.id,
  user: { id: users.id, name: users.name, email: users.email, image: users.image },
  role: sql<ProjectRole>`${projectMembers.role}`,
  permissions: projectMembers.permissions,
  addedAt: projectMembers.createdAt,
};

const inProject = (projectId: string) =>
  and(eq(projectMembers.organizationId, currentOrg), eq(projectMembers.projectId, projectId));

/** One page of a project's members, by name. */
export async function listProjectMembers(
  tx: TenantTransaction,
  projectId: string,
  filter: ProjectMemberFilter = {},
): Promise<{ items: ProjectMember[]; total: number }> {
  const conditions: (SQL | undefined)[] = [inProject(projectId)];
  if (filter.q) {
    const pattern = escapeLike(filter.q);
    conditions.push(or(sql`${users.name} ilike ${pattern}`, sql`${users.email} ilike ${pattern}`));
  }
  if (filter.roles?.length) conditions.push(inArray(projectMembers.role, [...filter.roles]));
  const where = and(...conditions);
  const items = await tx
    .select(memberColumns)
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(where)
    .orderBy(asc(sql`lower(${users.name})`), asc(projectMembers.id))
    .offset(filter.offset ?? 0)
    .limit(filter.limit ?? 50);
  const [counted] = await tx
    .select({ total: count() })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(where);
  return { items, total: counted?.total ?? 0 };
}

/** One member of a project in the current organization, or null. */
export async function getProjectMember(
  tx: TenantTransaction,
  projectId: string,
  id: string,
): Promise<ProjectMember | null> {
  const [row] = await tx
    .select(memberColumns)
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(and(inProject(projectId), eq(projectMembers.id, id)));
  return row ?? null;
}

/**
 * Adds an active member of the organization to a project of it and audits it (OQ-072). Throws
 * `NotOrganizationMemberError` or `AlreadyProjectMemberError` (the caller's transaction is then aborted).
 */
export async function addProjectMember(
  tx: TenantTransaction,
  projectId: string,
  input: { userId: string; role: Exclude<ProjectRole, "client"> },
): Promise<ProjectMember> {
  await assertActiveMember(tx, input.userId, "user_id");
  let id: string;
  try {
    const [row] = await tx
      .insert(projectMembers)
      .values({ organizationId: currentOrg, projectId, userId: input.userId, role: input.role })
      .returning({ id: projectMembers.id });
    if (!row) throw new Error("project member insert returned no row");
    id = row.id;
  } catch (err) {
    if (isUniqueViolation(err, "project_members_project_user_key")) throw new AlreadyProjectMemberError();
    throw err;
  }
  await recordAudit(tx, {
    action: "project_member.added",
    targetType: "project_member",
    targetId: id,
    projectId,
    after: { user_id: input.userId, role: input.role },
  });
  return (await getProjectMember(tx, projectId, id)) as ProjectMember;
}

async function lockProjectMember(tx: TenantTransaction, projectId: string, id: string) {
  const [row] = await tx
    .select({ userId: projectMembers.userId, role: sql<ProjectRole>`${projectMembers.role}` })
    .from(projectMembers)
    .where(and(inProject(projectId), eq(projectMembers.id, id)))
    .for("update");
  return row ?? null;
}

/** Changes a project member's role and audits it. Null if the member is not in the project. */
export async function updateProjectMember(
  tx: TenantTransaction,
  projectId: string,
  id: string,
  role: Exclude<ProjectRole, "client">,
): Promise<ProjectMember | null> {
  const target = await lockProjectMember(tx, projectId, id);
  if (!target) return null;
  if (target.role !== role) {
    await tx
      .update(projectMembers)
      .set({ role })
      .where(and(inProject(projectId), eq(projectMembers.id, id)));
    await recordAudit(tx, {
      action: "project_member.role_changed",
      targetType: "project_member",
      targetId: id,
      projectId,
      before: { user_id: target.userId, role: target.role },
      after: { user_id: target.userId, role },
    });
  }
  return getProjectMember(tx, projectId, id);
}

/** Removes a project member and audits it. False if the member is not in the project. */
export async function removeProjectMember(
  tx: TenantTransaction,
  projectId: string,
  id: string,
): Promise<boolean> {
  const target = await lockProjectMember(tx, projectId, id);
  if (!target) return false;
  await tx.delete(projectMembers).where(and(inProject(projectId), eq(projectMembers.id, id)));
  await recordAudit(tx, {
    action: "project_member.removed",
    targetType: "project_member",
    targetId: id,
    projectId,
    before: { user_id: target.userId, role: target.role },
    after: null,
  });
  return true;
}
