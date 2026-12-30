// Project shares and the client portal (T-082, FR-10.3, FR-10.4, FR-6.5, BR-014, BR-015, AC-23, AC-27, AC-28;
// OQ-052, OQ-166 – OQ-169). Managing a share runs in the project's organization (`withTenant`) and is audited in
// the same transaction. The portal reads run in the shared-with organization's own context (`withShare`): the
// `share_read` policies of migration 0030 decide what is visible, and these functions filter on the project only.
import { and, asc, count, desc, eq, isNotNull, isNull, ne, notInArray, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import { isUniqueViolation } from "./auth.js";
import { approvals, changeRequests, projectShares } from "./schema/collaboration.js";
import { documents } from "./schema/documents.js";
import { releases } from "./schema/git.js";
import { milestones, tasks } from "./schema/tasks.js";
import { organizations, projects } from "./schema/tenancy.js";
import { type TenantTransaction, withTenant, withUser } from "./tenant.js";
import type { Database } from "./types.js";

export type SharePermissionFlag =
  | "read_only"
  | "task_visibility"
  | "document_visibility"
  | "approval"
  | "comment";

/** The project has a live share with that organization already (`project_shares_live_key`). */
export class ShareExistsError extends Error {
  constructor() {
    super("the project is shared with this organization already");
    this.name = "ShareExistsError";
  }
}

/** Sharing a project with its own organization (`project_shares_other_organization_check`). */
export class OwnOrganizationShareError extends Error {
  constructor() {
    super("a project cannot be shared with its own organization");
    this.name = "OwnOrganizationShareError";
  }
}

export interface ProjectShareRecord {
  id: string;
  projectId: string;
  sharedWith: { id: string; name: string };
  permissions: SharePermissionFlag[];
  createdBy: { id: string; name: string } | null;
  createdAt: Date;
  revokedAt: Date | null;
  revokedBy: { id: string; name: string } | null;
}

/** Flags in a stable order, without repeats. */
const ORDER: readonly SharePermissionFlag[] = [
  "read_only",
  "task_visibility",
  "document_visibility",
  "approval",
  "comment",
];
const normalize = (flags: readonly SharePermissionFlag[]) => ORDER.filter((f) => flags.includes(f));

// ---------------------------------------------------------------------------------------------------------
// Managing shares: the project's organization

/** An organization by its slug, for an active member of the current organization; id and name only (OQ-166). */
export async function findOrganizationBySlug(
  tx: TenantTransaction,
  slug: string,
): Promise<{ id: string; name: string } | null> {
  const rows = await tx.execute(sql`select id, name from app.find_organization_by_slug(${slug})`);
  const row = rows[0] as { id: string; name: string } | undefined;
  return row ?? null;
}

const shareColumns = {
  id: projectShares.id,
  projectId: projectShares.projectId,
  sharedWithId: projectShares.sharedWithOrganizationId,
  sharedWithName: organizations.name,
  permissions: projectShares.permissions,
  createdById: projectShares.createdBy,
  createdByName: sql<string | null>`(select u.name from users u where u.id = ${projectShares.createdBy})`,
  createdAt: projectShares.createdAt,
  revokedAt: projectShares.revokedAt,
  revokedById: projectShares.revokedBy,
  revokedByName: sql<string | null>`(select u.name from users u where u.id = ${projectShares.revokedBy})`,
};

type ShareRow = {
  id: string;
  projectId: string;
  sharedWithId: string;
  sharedWithName: string | null;
  permissions: string[];
  createdById: string | null;
  createdByName: string | null;
  createdAt: Date;
  revokedAt: Date | null;
  revokedById: string | null;
  revokedByName: string | null;
};

function toRecord(r: ShareRow): ProjectShareRecord {
  return {
    id: r.id,
    projectId: r.projectId,
    sharedWith: { id: r.sharedWithId, name: r.sharedWithName ?? "" },
    permissions: normalize(r.permissions as SharePermissionFlag[]),
    createdBy: r.createdById ? { id: r.createdById, name: r.createdByName ?? "" } : null,
    createdAt: r.createdAt,
    revokedAt: r.revokedAt,
    revokedBy: r.revokedById ? { id: r.revokedById, name: r.revokedByName ?? "" } : null,
  };
}

/** The project's shares, live ones first, then newest first; revoked shares are kept as history. */
export async function listProjectShares(
  tx: TenantTransaction,
  projectId: string,
): Promise<ProjectShareRecord[]> {
  const rows = await tx
    .select(shareColumns)
    .from(projectShares)
    .leftJoin(organizations, eq(organizations.id, projectShares.sharedWithOrganizationId))
    .where(
      and(
        eq(projectShares.organizationId, sql`app.current_org_id()`),
        eq(projectShares.projectId, projectId),
      ),
    )
    .orderBy(
      sql`${projectShares.revokedAt} is not null`,
      desc(projectShares.createdAt),
      desc(projectShares.id),
    );
  return rows.map(toRecord);
}

/** One share of the project, live or revoked. */
export async function getProjectShare(
  tx: TenantTransaction,
  projectId: string,
  shareId: string,
): Promise<ProjectShareRecord | null> {
  const [row] = await tx
    .select(shareColumns)
    .from(projectShares)
    .leftJoin(organizations, eq(organizations.id, projectShares.sharedWithOrganizationId))
    .where(
      and(
        eq(projectShares.organizationId, sql`app.current_org_id()`),
        eq(projectShares.projectId, projectId),
        eq(projectShares.id, shareId),
      ),
    );
  return row ? toRecord(row) : null;
}

const auditShape = (s: ProjectShareRecord) => ({
  shared_with_organization_id: s.sharedWith.id,
  permissions: s.permissions,
});

/** Shares the project with another organization, explicitly and audited (FR-10.3, AC-27). */
export async function createProjectShare(
  tx: TenantTransaction,
  input: { projectId: string; sharedWithOrganizationId: string; permissions: readonly SharePermissionFlag[] },
): Promise<ProjectShareRecord> {
  const [own] = await tx.execute(sql`select app.current_org_id() as id`);
  if ((own as { id: string } | undefined)?.id === input.sharedWithOrganizationId) {
    throw new OwnOrganizationShareError();
  }
  let id: string;
  try {
    // A savepoint, so a duplicate leaves the caller's transaction usable.
    id = await tx.transaction(async (sp) => {
      const [row] = await sp
        .insert(projectShares)
        .values({
          organizationId: sql`app.current_org_id()`,
          projectId: input.projectId,
          sharedWithOrganizationId: input.sharedWithOrganizationId,
          permissions: normalize(input.permissions),
        })
        .returning({ id: projectShares.id });
      if (!row) throw new Error("share insert returned no row");
      return row.id;
    });
  } catch (err) {
    if (isUniqueViolation(err, "project_shares_live_key")) throw new ShareExistsError();
    throw err;
  }
  const share = (await getProjectShare(tx, input.projectId, id)) as ProjectShareRecord;
  await recordAudit(tx, {
    action: "project_share.created",
    targetType: "project_share",
    targetId: id,
    projectId: input.projectId,
    after: auditShape(share),
  });
  return share;
}

/** Replaces a live share's permissions; `null` when there is no such live share. Audited when they change. */
export async function updateProjectShare(
  tx: TenantTransaction,
  projectId: string,
  shareId: string,
  permissions: readonly SharePermissionFlag[],
): Promise<ProjectShareRecord | null> {
  const before = await getProjectShare(tx, projectId, shareId);
  if (!before || before.revokedAt) return null;
  const next = normalize(permissions);
  if (next.join() === before.permissions.join()) return before;
  await tx
    .update(projectShares)
    .set({ permissions: next })
    .where(and(eq(projectShares.id, shareId), isNull(projectShares.revokedAt)));
  const after = (await getProjectShare(tx, projectId, shareId)) as ProjectShareRecord;
  await recordAudit(tx, {
    action: "project_share.changed",
    targetType: "project_share",
    targetId: shareId,
    projectId,
    before: auditShape(before),
    after: auditShape(after),
  });
  return after;
}

/**
 * Revokes a live share; it ends the shared-with organization's access on its next request (AC-28). `null` when
 * there is no such share; a share revoked already is returned as it is, with no second audit entry.
 */
export async function revokeProjectShare(
  tx: TenantTransaction,
  projectId: string,
  shareId: string,
): Promise<ProjectShareRecord | null> {
  const before = await getProjectShare(tx, projectId, shareId);
  if (!before || before.revokedAt) return before;
  await tx
    .update(projectShares)
    .set({ revokedAt: sql`now()`, revokedBy: sql`app.current_user_id()` })
    .where(and(eq(projectShares.id, shareId), isNull(projectShares.revokedAt)));
  const after = (await getProjectShare(tx, projectId, shareId)) as ProjectShareRecord;
  await recordAudit(tx, {
    action: "project_share.revoked",
    targetType: "project_share",
    targetId: shareId,
    projectId,
    before: auditShape(before),
  });
  return after;
}

// ---------------------------------------------------------------------------------------------------------
// The shared-with organization

/** A live share reaching the acting user: the project's organization and the organization it is shared with. */
export interface ShareGrant {
  shareId: string;
  /** The project's organization. */
  organizationId: string;
  /** The organization the project is shared with; the caller is an active member of it. */
  sharedWithOrganizationId: string;
  permissions: SharePermissionFlag[];
}

/**
 * The live shares of `projectId` held by an organization the user is an active member of, oldest first. Read on
 * every request, so a revoked share or an ended membership stops access at once (NFR-17, AC-28).
 */
export async function findProjectShares(
  db: Database,
  userId: string,
  projectId: string,
): Promise<ShareGrant[]> {
  const rows = await withUser(db, userId, (tx) =>
    tx.execute(
      sql`select share_id, organization_id, shared_with_organization_id, permissions
        from app.find_project_shares(${projectId})`,
    ),
  );
  return (rows as unknown as Record<string, unknown>[]).map((r) => ({
    shareId: r.share_id as string,
    organizationId: r.organization_id as string,
    sharedWithOrganizationId: r.shared_with_organization_id as string,
    permissions: normalize(r.permissions as SharePermissionFlag[]),
  }));
}

export interface SharedProjectEntry {
  shareId: string;
  project: { id: string; name: string; status: string };
  organization: { id: string; name: string };
  permissions: SharePermissionFlag[];
  sharedAt: Date;
}

/** The projects shared with organization `orgId`, for an active member of it (the project list's second part). */
export async function listSharedProjects(
  db: Database,
  ctx: { orgId: string; userId: string },
): Promise<SharedProjectEntry[]> {
  const rows = await withTenant(db, ctx, (tx) =>
    tx.execute(
      sql`select share_id, project_id, project_name, project_status, organization_id, organization_name,
          permissions, shared_at
        from app.list_shared_projects()`,
    ),
  );
  return (rows as unknown as Record<string, unknown>[]).map((r) => ({
    shareId: r.share_id as string,
    project: {
      id: r.project_id as string,
      name: r.project_name as string,
      status: r.project_status as string,
    },
    organization: { id: r.organization_id as string, name: r.organization_name as string },
    permissions: normalize(r.permissions as SharePermissionFlag[]),
    sharedAt: new Date(r.shared_at as string),
  }));
}

// Portal reads: run inside `withShare`; RLS shows only what the share carries.

const PORTAL_LIST_LIMIT = 20;

export interface PortalOverview {
  project: {
    id: string;
    name: string;
    description: string | null;
    status: string;
    startDate: string | null;
    targetDate: string | null;
  };
  organization: { id: string; name: string } | null;
  milestones: {
    id: string;
    name: string;
    description: string | null;
    status: string;
    targetDate: string | null;
    /** Task counts; null without `task_visibility`. */
    tasks: { total: number; done: number } | null;
  }[];
  /** Done tasks, latest first; empty without `task_visibility`. */
  completedTasks: PortalTask[];
  /** Open tasks by due date; empty without `task_visibility`. */
  upcomingTasks: PortalTask[];
  pendingApprovals: {
    id: string;
    entityType: string;
    /** The change request decided on, when the approval is for one. */
    changeRequest: { id: string; code: string; title: string } | null;
    /** The requirement version decided on, when the approval is for one (T-081). */
    requirement: { id: string; code: string; title: string; version: number } | null;
    /** The milestone decided on, when the approval is for a deliverable (T-081). */
    milestone: { id: string; name: string } | null;
    createdAt: Date;
  }[];
  changeRequests: {
    id: string;
    code: string;
    title: string;
    reason: string;
    status: string;
    updatedAt: Date;
  }[];
  releases: { id: string; tag: string; name: string | null; publishedAt: Date | null }[];
  /** Shared documents; 0 without `document_visibility`. */
  documentCount: number;
}

export interface PortalTask {
  id: string;
  title: string;
  status: string;
  type: string;
  milestoneId: string | null;
  dueDate: string | null;
  updatedAt: Date;
}

const taskColumns = {
  id: tasks.id,
  title: tasks.title,
  status: tasks.status,
  type: tasks.type,
  milestoneId: tasks.milestoneId,
  dueDate: tasks.dueDate,
  updatedAt: tasks.updatedAt,
};

/** The portal's project page (FR-6.5): what the client may see of the project, nothing internal (BR-014). */
export async function getPortalOverview(
  tx: TenantTransaction,
  projectId: string,
): Promise<PortalOverview | null> {
  const [project] = await tx
    .select({
      id: projects.id,
      name: projects.name,
      description: projects.description,
      status: projects.status,
      startDate: projects.startDate,
      targetDate: projects.targetDate,
      organizationId: projects.organizationId,
    })
    .from(projects)
    .where(eq(projects.id, projectId));
  if (!project) return null;
  const { organizationId, ...projectFields } = project;

  const [organization] = await tx
    .select({ id: organizations.id, name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, organizationId));

  const milestoneRows = await tx
    .select({
      id: milestones.id,
      name: milestones.name,
      description: milestones.description,
      status: milestones.status,
      targetDate: milestones.targetDate,
    })
    .from(milestones)
    .where(eq(milestones.projectId, projectId))
    .orderBy(asc(milestones.position), sql`${milestones.targetDate} asc nulls last`, asc(milestones.id));

  // Without `task_visibility` RLS shows no task: the counts below would read zero, so they are left out.
  const [visible] = await tx.execute(sql`select app.share_allows(${projectId}, 'task_visibility') as ok`);
  const tasksVisible = (visible as { ok: boolean } | undefined)?.ok === true;

  const counts = tasksVisible
    ? await tx
        .select({
          milestoneId: tasks.milestoneId,
          total: count(),
          done: sql<number>`count(*) filter (where ${tasks.status} = 'done')`.mapWith(Number),
        })
        .from(tasks)
        .where(
          and(eq(tasks.projectId, projectId), ne(tasks.status, "cancelled"), isNotNull(tasks.milestoneId)),
        )
        .groupBy(tasks.milestoneId)
    : [];
  const byMilestone = new Map(counts.map((c) => [c.milestoneId, { total: c.total, done: c.done }]));

  const completedTasks = tasksVisible
    ? await tx
        .select(taskColumns)
        .from(tasks)
        .where(and(eq(tasks.projectId, projectId), eq(tasks.status, "done")))
        .orderBy(desc(tasks.updatedAt), desc(tasks.id))
        .limit(PORTAL_LIST_LIMIT)
    : [];
  const upcomingTasks = tasksVisible
    ? await tx
        .select(taskColumns)
        .from(tasks)
        .where(and(eq(tasks.projectId, projectId), notInArray(tasks.status, ["done", "cancelled"])))
        .orderBy(sql`${tasks.dueDate} asc nulls last`, desc(tasks.updatedAt), asc(tasks.id))
        .limit(PORTAL_LIST_LIMIT)
    : [];

  const changeRequestRows = await tx
    .select({
      id: changeRequests.id,
      code: changeRequests.code,
      title: changeRequests.title,
      reason: changeRequests.reason,
      status: changeRequests.status,
      updatedAt: changeRequests.updatedAt,
    })
    .from(changeRequests)
    .where(eq(changeRequests.projectId, projectId))
    .orderBy(desc(changeRequests.updatedAt), desc(changeRequests.id));
  const crById = new Map(changeRequestRows.map((c) => [c.id, c]));

  const approvalRows = await tx
    .select({
      id: approvals.id,
      entityType: approvals.entityType,
      entityId: approvals.entityId,
      entityVersion: approvals.entityVersion,
      createdAt: approvals.createdAt,
      // RLS shows the client the version a client approval names (OQ-178).
      requirementCode: sql<
        string | null
      >`(select q.code from requirements q where q.id = ${approvals.entityId})`,
      requirementTitle: sql<string | null>`(select v.title from requirement_versions v
        where v.requirement_id = ${approvals.entityId} and v.version = ${approvals.entityVersion})`,
    })
    .from(approvals)
    .where(and(eq(approvals.projectId, projectId), eq(approvals.status, "pending")))
    .orderBy(asc(approvals.createdAt), asc(approvals.id));
  const milestoneName = new Map(milestoneRows.map((m) => [m.id, m.name]));

  const releaseRows = await tx
    .select({ id: releases.id, tag: releases.tag, name: releases.name, publishedAt: releases.publishedAt })
    .from(releases)
    .where(eq(releases.projectId, projectId))
    .orderBy(sql`${releases.publishedAt} desc nulls last`, desc(releases.createdAt))
    .limit(PORTAL_LIST_LIMIT);

  const [docs] = await tx.select({ n: count() }).from(documents).where(eq(documents.projectId, projectId));

  return {
    project: projectFields,
    organization: organization ?? null,
    milestones: milestoneRows.map((m) => ({
      ...m,
      tasks: tasksVisible ? (byMilestone.get(m.id) ?? { total: 0, done: 0 }) : null,
    })),
    completedTasks,
    upcomingTasks,
    pendingApprovals: approvalRows.map((a) => {
      const cr = a.entityType === "change_request" ? crById.get(a.entityId) : undefined;
      return {
        id: a.id,
        entityType: a.entityType,
        changeRequest: cr ? { id: cr.id, code: cr.code, title: cr.title } : null,
        requirement:
          a.entityType === "requirement" && a.requirementCode !== null && a.entityVersion !== null
            ? {
                id: a.entityId,
                code: a.requirementCode,
                title: a.requirementTitle ?? "",
                version: a.entityVersion,
              }
            : null,
        milestone:
          a.entityType === "deliverable" && milestoneName.has(a.entityId)
            ? { id: a.entityId, name: milestoneName.get(a.entityId) ?? "" }
            : null,
        createdAt: a.createdAt,
      };
    }),
    changeRequests: changeRequestRows,
    releases: releaseRows,
    documentCount: docs?.n ?? 0,
  };
}

export interface PortalDocument {
  id: string;
  title: string;
  type: string;
  format: string;
  version: number;
  updatedAt: Date;
}

/** The project's shared documents (visibility `shared`), by title; empty without `document_visibility`. */
export async function listPortalDocuments(
  tx: TenantTransaction,
  projectId: string,
): Promise<PortalDocument[]> {
  return tx
    .select({
      id: documents.id,
      title: documents.title,
      type: documents.type,
      format: documents.format,
      version: documents.version,
      updatedAt: documents.updatedAt,
    })
    .from(documents)
    .where(eq(documents.projectId, projectId))
    .orderBy(asc(documents.title), asc(documents.id));
}

/** One shared document with its content; null when the share does not show it. */
export async function getPortalDocument(
  tx: TenantTransaction,
  projectId: string,
  documentId: string,
): Promise<(PortalDocument & { content: string }) | null> {
  const [row] = await tx
    .select({
      id: documents.id,
      title: documents.title,
      type: documents.type,
      format: documents.format,
      version: documents.version,
      updatedAt: documents.updatedAt,
      content: documents.content,
    })
    .from(documents)
    .where(and(eq(documents.projectId, projectId), eq(documents.id, documentId)));
  return row ?? null;
}

/** Whether the share shows document `documentId` (SSE, OQ-085): RLS answers inside `withShare`. */
export async function portalDocumentVisible(
  tx: TenantTransaction,
  documentId: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ projectId: documents.projectId })
    .from(documents)
    .where(eq(documents.id, documentId));
  return row?.projectId ?? null;
}
