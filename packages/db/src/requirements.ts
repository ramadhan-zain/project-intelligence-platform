// Requirements, their versions, approval decisions and task links (T-080, FR-2.3, FR-5.6, FR-5.7, FR-5.11, AC-11,
// AC-12; OQ-152 – OQ-155). The `requirements` row is the latest version; `requirement_versions` keeps every version.
// An edit of the content never changes a version: it inserts the next one, as a draft not yet requested for approval
// (OQ-153). Once a version is approved the content changes only through an approved change request (BR-011,
// OQ-176; `change-requests.ts`). An approved version is frozen by a trigger (migration 0011); a decision is taken
// once, on the latest version only, and is recorded as an `approvals` row and in the audit log (OQ-154).
import { and, asc, count, desc, eq, ilike, inArray, or, type SQL, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import { isUniqueViolation } from "./auth.js";
import { VersionConflictError } from "./organizations.js";
import {
  approvals,
  requirements,
  requirementTaskLinks,
  requirementVersions,
} from "./schema/collaboration.js";
import { tasks } from "./schema/tasks.js";
import { type TenantTransaction, withUser } from "./tenant.js";
import type { Database } from "./types.js";

export type Requirement = typeof requirements.$inferSelect;

/** Fields whose change makes a new version (OQ-153). */
export const REQUIREMENT_CONTENT_FIELDS = ["title", "description", "acceptanceCriteria", "priority"] as const;
type ContentField = (typeof REQUIREMENT_CONTENT_FIELDS)[number];
export type RequirementContent = Pick<Requirement, ContentField>;

/** Statuses set on the requirement itself, without a new version (OQ-155). */
export const REQUIREMENT_SET_STATUSES = ["implemented", "verified", "obsolete"] as const;
export type RequirementSetStatus = (typeof REQUIREMENT_SET_STATUSES)[number];

export type RequirementDecision = "approved" | "rejected";

/** Another requirement of the project has the code. */
export class RequirementCodeTakenError extends Error {
  constructor(readonly code: string) {
    super(`requirement code ${code} is taken`);
    this.name = "RequirementCodeTakenError";
  }
}

/**
 * A decision that cannot be taken: the version was decided already, or it is not the latest one. `implemented`
 * and `verified` need the latest version to be approved (`not_approved`). A requirement with an approved version
 * changes its content only through a change request (`change_request_required`, BR-011, OQ-176).
 */
export class RequirementStateError extends Error {
  constructor(
    readonly reason: "already_decided" | "version_superseded" | "not_approved" | "change_request_required",
  ) {
    super(reason);
    this.name = "RequirementStateError";
  }
}

/** The organization and project of a requirement, for a user who is an active member of its organization. */
export async function findRequirementScope(
  db: Database,
  userId: string,
  requirementId: string,
): Promise<{ orgId: string; projectId: string } | null> {
  const rows = await withUser(db, userId, (tx) =>
    tx.execute(sql`select organization_id, project_id from app.find_requirement_scope(${requirementId})`),
  );
  const row = rows[0] as { organization_id: string; project_id: string } | undefined;
  return row ? { orgId: row.organization_id, projectId: row.project_id } : null;
}

/**
 * The project's next free `REQ-<n>`: one more than the highest such code (OQ-155). A transaction lock per project
 * serializes concurrent creations, so two of them never pick the same code.
 */
async function nextRequirementCode(tx: TenantTransaction, projectId: string): Promise<string> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('requirement_code'), hashtext(${projectId}))`);
  const rows = (await tx.execute(sql`
    select coalesce(max(substring(code from 5)::int), 0) + 1 as next from requirements
    where project_id = ${projectId} and code ~ '^REQ-[0-9]{1,9}$'`)) as unknown as { next: number }[];
  return `REQ-${rows[0]?.next ?? 1}`;
}

export interface NewRequirement extends RequirementContent {
  organizationId: string;
  projectId: string;
  /** Absent: the next `REQ-<n>`. */
  code?: string;
}

/** Inserts a requirement and its version 1, a draft. Throws `RequirementCodeTakenError`. */
export async function createRequirement(tx: TenantTransaction, input: NewRequirement): Promise<Requirement> {
  const code = input.code ?? (await nextRequirementCode(tx, input.projectId));
  let requirement: Requirement | undefined;
  try {
    [requirement] = await tx.transaction((sp) =>
      sp
        .insert(requirements)
        .values({
          organizationId: input.organizationId,
          projectId: input.projectId,
          code,
          title: input.title,
          description: input.description,
          acceptanceCriteria: input.acceptanceCriteria,
          priority: input.priority,
          status: "draft",
          approvalStatus: "not_requested",
          version: 1,
        })
        .returning(),
    );
  } catch (err) {
    if (isUniqueViolation(err, "requirements_project_code_key")) throw new RequirementCodeTakenError(code);
    throw err;
  }
  if (!requirement) throw new Error("requirement insert returned no row");
  await writeVersion(tx, requirement);
  return requirement;
}

/** Whether the requirement has an approved version. */
export async function hasApprovedVersion(tx: TenantTransaction, requirementId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: requirementVersions.id })
    .from(requirementVersions)
    .where(
      and(
        eq(requirementVersions.requirementId, requirementId),
        eq(requirementVersions.approvalStatus, "approved"),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Withdraws the internal approvals still pending on the requirement: a newer version replaces what they ask. */
async function withdrawPendingApprovals(tx: TenantTransaction, requirementId: string): Promise<void> {
  await tx
    .update(approvals)
    .set({ status: "withdrawn" })
    .where(
      and(
        eq(approvals.entityType, "requirement"),
        eq(approvals.entityId, requirementId),
        eq(approvals.approvalType, "internal"),
        eq(approvals.status, "pending"),
      ),
    );
}

async function writeVersion(tx: TenantTransaction, r: Requirement): Promise<void> {
  await tx.insert(requirementVersions).values({
    organizationId: r.organizationId,
    projectId: r.projectId,
    requirementId: r.id,
    version: r.version,
    title: r.title,
    description: r.description,
    acceptanceCriteria: r.acceptanceCriteria,
    priority: r.priority,
    status: r.status,
    approvalStatus: r.approvalStatus,
  });
}

async function lockRequirement(tx: TenantTransaction, requirementId: string): Promise<Requirement | null> {
  const [current] = await tx
    .select()
    .from(requirements)
    .where(eq(requirements.id, requirementId))
    .for("update");
  return current ?? null;
}

export interface RequirementPatch extends Partial<RequirementContent> {
  status?: RequirementSetStatus;
}

/**
 * Applies `patch`. A change of the content writes the next version, a draft not requested for approval, and the
 * requirement follows it; the versions before stay as they were (OQ-153). Once a version is approved the content
 * changes only through a change request: throws `RequirementStateError("change_request_required")` (OQ-176). A
 * status alone changes the requirement only: `implemented` and `verified` need its latest version approved. A
 * patch that changes nothing writes nothing.
 * Null when the organization has no such requirement; `expectedVersion` other than the current one throws
 * `VersionConflictError`.
 */
export async function updateRequirement(
  tx: TenantTransaction,
  requirementId: string,
  patch: RequirementPatch,
  options: { expectedVersion?: number } = {},
): Promise<Requirement | null> {
  const current = await lockRequirement(tx, requirementId);
  if (!current) return null;
  if (options.expectedVersion !== undefined && options.expectedVersion !== current.version) {
    throw new VersionConflictError(current);
  }

  const changed = REQUIREMENT_CONTENT_FIELDS.filter((f) => patch[f] !== undefined && patch[f] !== current[f]);
  if (changed.length > 0) {
    if (await hasApprovedVersion(tx, requirementId)) {
      throw new RequirementStateError("change_request_required");
    }
    await withdrawPendingApprovals(tx, requirementId);
    const [updated] = await tx
      .update(requirements)
      .set({
        ...Object.fromEntries(changed.map((f) => [f, patch[f]])),
        version: current.version + 1,
        status: "draft",
        approvalStatus: "not_requested",
      })
      .where(eq(requirements.id, requirementId))
      .returning();
    if (!updated) throw new Error("requirement update returned no row");
    await writeVersion(tx, updated);
    return updated;
  }

  if (patch.status === undefined || patch.status === current.status) return current;
  if (patch.status !== "obsolete" && current.approvalStatus !== "approved") {
    throw new RequirementStateError("not_approved");
  }
  const [updated] = await tx
    .update(requirements)
    .set({ status: patch.status })
    .where(eq(requirements.id, requirementId))
    .returning();
  return updated ?? null;
}

/**
 * Approves or rejects `version`, which must be the latest and not decided yet (OQ-154). Writes the decision on
 * the version (an approved one is frozen from then on), on the requirement, as an `approvals` row, and in the audit
 * log (`requirement.approved` / `requirement.rejected`, OQ-030). Null when the requirement or version does not
 * exist; otherwise throws `RequirementStateError` for a version that cannot be decided.
 */
export async function decideRequirementVersion(
  tx: TenantTransaction,
  requirementId: string,
  version: number,
  input: { decision: RequirementDecision; comment: string | null; userId: string },
): Promise<Requirement | null> {
  const current = await lockRequirement(tx, requirementId);
  if (!current) return null;
  const [target] = await tx
    .select()
    .from(requirementVersions)
    .where(
      and(eq(requirementVersions.requirementId, requirementId), eq(requirementVersions.version, version)),
    );
  if (!target) return null;
  if (target.approvalStatus === "approved" || target.approvalStatus === "rejected") {
    throw new RequirementStateError("already_decided");
  }
  if (target.version !== current.version) throw new RequirementStateError("version_superseded");

  const approved = input.decision === "approved";
  const decidedAt = new Date();
  await tx
    .update(requirementVersions)
    .set({
      approvalStatus: input.decision,
      status: approved ? "approved" : target.status,
      approvedBy: approved ? input.userId : null,
      approvedAt: approved ? decidedAt : null,
    })
    .where(eq(requirementVersions.id, target.id));
  const [updated] = await tx
    .update(requirements)
    .set({ approvalStatus: input.decision, status: approved ? "approved" : current.status })
    .where(eq(requirements.id, requirementId))
    .returning();
  if (!updated) throw new Error("requirement update returned no row");
  // An approval asked for this version (T-081) records the decision; without one, the decision is its own record.
  const settled = await tx
    .update(approvals)
    .set({ status: input.decision, approverId: input.userId, decidedAt, comment: input.comment })
    .where(
      and(
        eq(approvals.entityType, "requirement"),
        eq(approvals.entityId, requirementId),
        eq(approvals.entityVersion, version),
        eq(approvals.approvalType, "internal"),
        eq(approvals.status, "pending"),
      ),
    )
    .returning({ id: approvals.id });
  if (settled.length === 0) {
    await tx.insert(approvals).values({
      organizationId: current.organizationId,
      projectId: current.projectId,
      entityType: "requirement",
      entityId: requirementId,
      entityVersion: version,
      approvalType: "internal",
      status: input.decision,
      approverId: input.userId,
      decidedAt,
      comment: input.comment,
    });
  }
  await recordAudit(tx, {
    action: approved ? "requirement.approved" : "requirement.rejected",
    targetType: "requirement",
    targetId: requirementId,
    projectId: current.projectId,
    before: { version, approval_status: target.approvalStatus },
    after: { version, approval_status: input.decision, comment: input.comment },
  });
  return updated;
}

// ---------------------------------------------------------------------------------------------------------
// Reads

export interface RequirementView {
  requirement: Requirement;
  createdBy: { id: string; name: string } | null;
  linkedTasks: number;
  /** The latest approved version, if any. */
  approvedVersion: number | null;
}

const viewColumns = {
  requirement: requirements,
  creatorName: sql<string | null>`(select u.name from users u where u.id = "requirements"."created_by")`,
  linkedTasks: sql<number>`(select count(*)::int from requirement_task_links l
    where l.requirement_id = "requirements"."id")`,
  approvedVersion: sql<number | null>`(select max(v.version) from requirement_versions v
    where v.requirement_id = "requirements"."id" and v.approval_status = 'approved')`,
};

function toView(row: {
  requirement: Requirement;
  creatorName: string | null;
  linkedTasks: number;
  approvedVersion: number | null;
}): RequirementView {
  const r = row.requirement;
  return {
    requirement: r,
    createdBy: r.createdBy && row.creatorName ? { id: r.createdBy, name: row.creatorName } : null,
    linkedTasks: row.linkedTasks,
    approvedVersion: row.approvedVersion,
  };
}

export interface RequirementFilter {
  /** Matches the code or the title, case-insensitive. */
  q?: string;
  statuses?: string[];
  approvalStatuses?: string[];
  sort?: { field: "code" | "updated_at"; direction: "asc" | "desc" };
  offset?: number;
  limit?: number;
}

/** The project's requirements, filtered, sorted and paged, with the total. */
export async function listRequirements(
  tx: TenantTransaction,
  projectId: string,
  filter: RequirementFilter = {},
): Promise<{ items: RequirementView[]; total: number }> {
  const conditions: (SQL | undefined)[] = [eq(requirements.projectId, projectId)];
  if (filter.q) {
    const pattern = `%${filter.q.replace(/[\\%_]/g, "\\$&")}%`;
    conditions.push(or(ilike(requirements.code, pattern), ilike(requirements.title, pattern)));
  }
  if (filter.statuses?.length) conditions.push(inArray(requirements.status, filter.statuses));
  if (filter.approvalStatuses?.length) {
    conditions.push(inArray(requirements.approvalStatus, filter.approvalStatuses));
  }
  const where = and(...conditions);
  const sort = filter.sort ?? { field: "code", direction: "asc" };
  // Codes sort by their number where they have one, so REQ-10 follows REQ-9.
  const order =
    sort.field === "code"
      ? [
          sql`regexp_replace(${requirements.code}, '[0-9]+$', '')`,
          sql`coalesce(substring(${requirements.code} from '[0-9]{1,9}$')::int, -1)`,
          requirements.code,
        ]
      : [requirements.updatedAt];
  const rows = await tx
    .select(viewColumns)
    .from(requirements)
    .where(where)
    .orderBy(...order.map((o) => (sort.direction === "asc" ? asc(o) : desc(o))), asc(requirements.id))
    .offset(filter.offset ?? 0)
    .limit(filter.limit ?? 50);
  const [counted] = await tx.select({ total: count() }).from(requirements).where(where);
  return { items: rows.map(toView), total: counted?.total ?? 0 };
}

export async function getRequirementView(
  tx: TenantTransaction,
  requirementId: string,
): Promise<RequirementView | null> {
  const [row] = await tx.select(viewColumns).from(requirements).where(eq(requirements.id, requirementId));
  return row ? toView(row) : null;
}

export interface RequirementVersionEntry extends RequirementContent {
  version: number;
  status: string;
  approvalStatus: string;
  /** Content fields that differ from the version before; all that are set for version 1. */
  changedFields: ContentField[];
  changedBy: { id: string; name: string } | null;
  approvedBy: { id: string; name: string } | null;
  approvedAt: Date | null;
  createdAt: Date;
}

const versionQuery = (requirementId: string) => sql`
  select v.*,
    lag(v.title) over w as prev_title, lag(v.description) over w as prev_description,
    lag(v.acceptance_criteria) over w as prev_acceptance_criteria, lag(v.priority) over w as prev_priority,
    lag(v.version) over w as prev_version,
    cb.name as changed_by_name, ab.name as approved_by_name
  from requirement_versions v
  left join users cb on cb.id = v.changed_by
  left join users ab on ab.id = v.approved_by
  where v.requirement_id = ${requirementId}
  window w as (order by v.version)`;

function toVersionEntry(r: Record<string, unknown>): RequirementVersionEntry {
  const first = r.prev_version == null;
  const columns: [ContentField, string][] = [
    ["title", "title"],
    ["description", "description"],
    ["acceptanceCriteria", "acceptance_criteria"],
    ["priority", "priority"],
  ];
  const changedFields = columns
    .filter(([, c]) => (first ? r[c] !== null && r[c] !== "" : r[c] !== r[`prev_${c}`]))
    .map(([f]) => f);
  const person = (id: unknown, name: unknown) =>
    id ? { id: id as string, name: (name as string) ?? "" } : null;
  return {
    version: r.version as number,
    title: r.title as string,
    description: r.description as string,
    acceptanceCriteria: r.acceptance_criteria as string,
    priority: r.priority as string | null,
    status: r.status as string,
    approvalStatus: r.approval_status as string,
    changedFields,
    changedBy: person(r.changed_by, r.changed_by_name),
    approvedBy: person(r.approved_by, r.approved_by_name),
    approvedAt: r.approved_at ? new Date(r.approved_at as string) : null,
    createdAt: new Date(r.created_at as string),
  };
}

/** The requirement's versions, newest first. */
export async function listRequirementVersions(
  tx: TenantTransaction,
  requirementId: string,
  page: { offset?: number; limit?: number } = {},
): Promise<{ items: RequirementVersionEntry[]; total: number }> {
  const rows = (await tx.execute(sql`
    select * from (${versionQuery(requirementId)}) x order by x.version desc
    offset ${page.offset ?? 0} limit ${page.limit ?? 50}`)) as unknown as Record<string, unknown>[];
  const [counted] = await tx
    .select({ total: count() })
    .from(requirementVersions)
    .where(eq(requirementVersions.requirementId, requirementId));
  return { items: rows.map(toVersionEntry), total: counted?.total ?? 0 };
}

export async function getRequirementVersion(
  tx: TenantTransaction,
  requirementId: string,
  version: number,
): Promise<RequirementVersionEntry | null> {
  const rows = (await tx.execute(sql`
    select * from (${versionQuery(requirementId)}) x where x.version = ${version}`)) as unknown as Record<
    string,
    unknown
  >[];
  return rows[0] ? toVersionEntry(rows[0]) : null;
}

// ---------------------------------------------------------------------------------------------------------
// Requirement ↔ task links (FR-5.11, OQ-152)

export interface LinkedTask {
  id: string;
  title: string;
  status: string;
  externalId: string | null;
  linkedAt: Date;
}

/** The tasks linked to the requirement, by title. */
export async function listRequirementTasks(
  tx: TenantTransaction,
  requirementId: string,
): Promise<LinkedTask[]> {
  return tx
    .select({
      id: tasks.id,
      title: tasks.title,
      status: tasks.status,
      externalId: tasks.externalId,
      linkedAt: requirementTaskLinks.createdAt,
    })
    .from(requirementTaskLinks)
    .innerJoin(tasks, eq(tasks.id, requirementTaskLinks.taskId))
    .where(eq(requirementTaskLinks.requirementId, requirementId))
    .orderBy(asc(tasks.title), asc(tasks.id));
}

export interface LinkedRequirement {
  id: string;
  code: string;
  title: string;
  status: string;
  approvalStatus: string;
  version: number;
  linkedAt: Date;
}

/** The requirements linked to the task, by code. */
export async function listTaskLinkedRequirements(
  tx: TenantTransaction,
  taskId: string,
): Promise<LinkedRequirement[]> {
  return tx
    .select({
      id: requirements.id,
      code: requirements.code,
      title: requirements.title,
      status: requirements.status,
      approvalStatus: requirements.approvalStatus,
      version: requirements.version,
      linkedAt: requirementTaskLinks.createdAt,
    })
    .from(requirementTaskLinks)
    .innerJoin(requirements, eq(requirements.id, requirementTaskLinks.requirementId))
    .where(eq(requirementTaskLinks.taskId, taskId))
    .orderBy(asc(requirements.code));
}

/**
 * Links the task to the requirement. Null when the task is not in the requirement's project (or not in the
 * organization); `created: false` when the link exists already.
 */
export async function linkRequirementTask(
  tx: TenantTransaction,
  requirement: Pick<Requirement, "id" | "projectId" | "organizationId">,
  taskId: string,
): Promise<{ created: boolean } | null> {
  const [task] = await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.projectId, requirement.projectId)));
  if (!task) return null;
  const inserted = await tx
    .insert(requirementTaskLinks)
    .values({
      organizationId: requirement.organizationId,
      projectId: requirement.projectId,
      requirementId: requirement.id,
      taskId,
    })
    .onConflictDoNothing()
    .returning({ id: requirementTaskLinks.id });
  return { created: inserted.length > 0 };
}

/** Removes the link; false when there was none. */
export async function unlinkRequirementTask(
  tx: TenantTransaction,
  requirementId: string,
  taskId: string,
): Promise<boolean> {
  const deleted = await tx
    .delete(requirementTaskLinks)
    .where(
      and(eq(requirementTaskLinks.requirementId, requirementId), eq(requirementTaskLinks.taskId, taskId)),
    )
    .returning({ id: requirementTaskLinks.id });
  return deleted.length > 0;
}
