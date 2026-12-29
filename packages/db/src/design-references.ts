// Design references, their review and approval, design feedback and implementation progress (T-083, FR-6.3,
// AC-21; OQ-012, OQ-053, OQ-156 – OQ-160). A reference starts `not_requested`; asking for a review makes it
// `pending` with a pending `approvals` row; approving or rejecting decides that row once and is audited
// (`design_reference.approved` / `.rejected`, OQ-030). Changing the URL withdraws the review: the design is not the
// one that was reviewed. Progress counts the reference's task and the tasks linked to its requirement.
import { and, asc, count, desc, eq, ilike, inArray, type SQL, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import { VersionConflictError } from "./organizations.js";
import {
  approvals,
  designReferenceComments,
  designReferences,
  requirements,
} from "./schema/collaboration.js";
import { tasks } from "./schema/tasks.js";
import { users } from "./schema/tenancy.js";
import { type TenantTransaction, withUser } from "./tenant.js";
import type { Database } from "./types.js";

export type DesignReference = typeof designReferences.$inferSelect;
export type DesignDecision = "approved" | "rejected";

/** Task statuses that mean work on the design has started (OQ-160). */
const STARTED_STATUSES = ["in_progress", "in_review", "blocked", "done"] as const;

/** The requirement or task named does not exist in the reference's project. */
export class DesignReferenceLinkError extends Error {
  constructor(readonly field: "requirement_id" | "task_id") {
    super(`${field} is not in the project`);
    this.name = "DesignReferenceLinkError";
  }
}

/**
 * A review step that cannot be taken: the reference is approved already (`already_decided`), or a decision is
 * asked for while no review is pending (`not_in_review`).
 */
export class DesignReferenceStateError extends Error {
  constructor(readonly reason: "already_decided" | "not_in_review") {
    super(reason);
    this.name = "DesignReferenceStateError";
  }
}

/** The organization and project of a design reference, for a user who is an active member of its organization. */
export async function findDesignReferenceScope(
  db: Database,
  userId: string,
  designReferenceId: string,
): Promise<{ orgId: string; projectId: string } | null> {
  const rows = await withUser(db, userId, (tx) =>
    tx.execute(
      sql`select organization_id, project_id from app.find_design_reference_scope(${designReferenceId})`,
    ),
  );
  const row = rows[0] as { organization_id: string; project_id: string } | undefined;
  return row ? { orgId: row.organization_id, projectId: row.project_id } : null;
}

// ---------------------------------------------------------------------------------------------------------
// Reads

export interface DesignProgress {
  /** Tasks counted: the reference's task and those linked to its requirement, cancelled ones left out. */
  total: number;
  done: number;
  /** Tasks in progress, in review, blocked or done. */
  started: number;
}

export interface DesignReferenceView {
  reference: DesignReference;
  createdBy: { id: string; name: string } | null;
  requirement: { id: string; code: string; title: string } | null;
  task: { id: string; title: string; status: string; externalId: string | null } | null;
  progress: DesignProgress;
  /** Work started before the design was approved (OQ-160). */
  outstanding: boolean;
  comments: number;
}

// The tasks a reference covers: its own task and those linked to its requirement (OQ-159), not cancelled.
const coveredTasks = sql`(
  select t.id, t.status from tasks t
  where t.status <> 'cancelled' and (
    t.id = "design_references"."task_id"
    or t.id in (select l.task_id from requirement_task_links l
      where l.requirement_id = "design_references"."requirement_id")))`;

const started = sql.raw(STARTED_STATUSES.map((s) => `'${s}'`).join(", "));

const viewColumns = {
  reference: designReferences,
  creatorName: sql<string | null>`(select u.name from users u where u.id = "design_references"."created_by")`,
  requirementCode: requirements.code,
  requirementTitle: requirements.title,
  taskTitle: tasks.title,
  taskStatus: tasks.status,
  taskExternalId: tasks.externalId,
  total: sql<number>`(select count(*)::int from ${coveredTasks} c)`,
  done: sql<number>`(select count(*)::int from ${coveredTasks} c where c.status = 'done')`,
  started: sql<number>`(select count(*)::int from ${coveredTasks} c where c.status in (${started}))`,
  comments: sql<number>`(select count(*)::int from design_reference_comments dc
    where dc.design_reference_id = "design_references"."id")`,
};

type ViewRow = {
  reference: DesignReference;
  creatorName: string | null;
  requirementCode: string | null;
  requirementTitle: string | null;
  taskTitle: string | null;
  taskStatus: string | null;
  taskExternalId: string | null;
  total: number;
  done: number;
  started: number;
  comments: number;
};

function toView(row: ViewRow): DesignReferenceView {
  const r = row.reference;
  return {
    reference: r,
    createdBy: r.createdBy && row.creatorName ? { id: r.createdBy, name: row.creatorName } : null,
    requirement:
      r.requirementId && row.requirementCode !== null
        ? { id: r.requirementId, code: row.requirementCode, title: row.requirementTitle ?? "" }
        : null,
    task:
      r.taskId && row.taskTitle !== null
        ? {
            id: r.taskId,
            title: row.taskTitle,
            status: row.taskStatus ?? "",
            externalId: row.taskExternalId,
          }
        : null,
    progress: { total: row.total, done: row.done, started: row.started },
    outstanding: r.approvalStatus !== "approved" && row.started > 0,
    comments: row.comments,
  };
}

function selectViews(tx: TenantTransaction) {
  return tx
    .select(viewColumns)
    .from(designReferences)
    .leftJoin(requirements, eq(requirements.id, designReferences.requirementId))
    .leftJoin(tasks, eq(tasks.id, designReferences.taskId));
}

export interface DesignReferenceFilter {
  /** Matches the title, case-insensitive. */
  q?: string;
  requirementId?: string;
  taskId?: string;
  approvalStatuses?: string[];
  /** Only references whose work started before approval (OQ-160). */
  outstanding?: boolean;
  offset?: number;
  limit?: number;
}

/** The project's design references, newest change first, filtered and paged, with the total. */
export async function listDesignReferences(
  tx: TenantTransaction,
  projectId: string,
  filter: DesignReferenceFilter = {},
): Promise<{ items: DesignReferenceView[]; total: number }> {
  const conditions: (SQL | undefined)[] = [eq(designReferences.projectId, projectId)];
  if (filter.q) {
    conditions.push(ilike(designReferences.title, `%${filter.q.replace(/[\\%_]/g, "\\$&")}%`));
  }
  if (filter.requirementId) conditions.push(eq(designReferences.requirementId, filter.requirementId));
  if (filter.taskId) conditions.push(eq(designReferences.taskId, filter.taskId));
  if (filter.approvalStatuses?.length) {
    conditions.push(inArray(designReferences.approvalStatus, filter.approvalStatuses));
  }
  if (filter.outstanding) {
    conditions.push(
      sql`${designReferences.approvalStatus} <> 'approved'
        and exists (select 1 from ${coveredTasks} c where c.status in (${started}))`,
    );
  }
  const where = and(...conditions);
  const rows = await selectViews(tx)
    .where(where)
    .orderBy(desc(designReferences.updatedAt), asc(designReferences.id))
    .offset(filter.offset ?? 0)
    .limit(filter.limit ?? 50);
  const [counted] = await tx.select({ total: count() }).from(designReferences).where(where);
  return { items: rows.map(toView), total: counted?.total ?? 0 };
}

export async function getDesignReferenceView(
  tx: TenantTransaction,
  designReferenceId: string,
): Promise<DesignReferenceView | null> {
  const [row] = await selectViews(tx).where(eq(designReferences.id, designReferenceId));
  return row ? toView(row) : null;
}

export interface DesignApprovalEntry {
  id: string;
  status: string;
  requestedBy: { id: string; name: string } | null;
  approver: { id: string; name: string } | null;
  comment: string | null;
  decidedAt: Date | null;
  createdAt: Date;
}

/** The reference's review requests and decisions, newest first. */
export async function listDesignReferenceApprovals(
  tx: TenantTransaction,
  designReferenceId: string,
): Promise<DesignApprovalEntry[]> {
  const rows = (await tx.execute(sql`
    select a.id, a.status, a.comment, a.decided_at, a.created_at,
      a.requested_by, rb.name as requested_by_name, a.approver_id, ab.name as approver_name
    from approvals a
    left join users rb on rb.id = a.requested_by
    left join users ab on ab.id = a.approver_id
    where a.entity_type = 'design_reference' and a.entity_id = ${designReferenceId}
    order by a.created_at desc, a.id`)) as unknown as Record<string, unknown>[];
  const person = (id: unknown, name: unknown) =>
    id ? { id: id as string, name: (name as string) ?? "" } : null;
  return rows.map((r) => ({
    id: r.id as string,
    status: r.status as string,
    requestedBy: person(r.requested_by, r.requested_by_name),
    approver: person(r.approver_id, r.approver_name),
    comment: (r.comment as string | null) ?? null,
    decidedAt: r.decided_at ? new Date(r.decided_at as string) : null,
    createdAt: new Date(r.created_at as string),
  }));
}

// ---------------------------------------------------------------------------------------------------------
// Writes

async function checkLinks(
  tx: TenantTransaction,
  projectId: string,
  links: { requirementId?: string | null; taskId?: string | null },
): Promise<void> {
  if (links.requirementId) {
    const [r] = await tx
      .select({ id: requirements.id })
      .from(requirements)
      .where(and(eq(requirements.id, links.requirementId), eq(requirements.projectId, projectId)));
    if (!r) throw new DesignReferenceLinkError("requirement_id");
  }
  if (links.taskId) {
    const [t] = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.id, links.taskId), eq(tasks.projectId, projectId)));
    if (!t) throw new DesignReferenceLinkError("task_id");
  }
}

export interface NewDesignReference {
  organizationId: string;
  projectId: string;
  title: string;
  url: string;
  requirementId: string | null;
  taskId: string | null;
}

/** Publishes a reference, not yet requested for review. Throws `DesignReferenceLinkError`. */
export async function createDesignReference(
  tx: TenantTransaction,
  input: NewDesignReference,
): Promise<DesignReference> {
  await checkLinks(tx, input.projectId, input);
  const [row] = await tx
    .insert(designReferences)
    .values({ ...input, approvalStatus: "not_requested", version: 1 })
    .returning();
  if (!row) throw new Error("design reference insert returned no row");
  return row;
}

async function lockReference(tx: TenantTransaction, id: string): Promise<DesignReference | null> {
  const [row] = await tx.select().from(designReferences).where(eq(designReferences.id, id)).for("update");
  return row ?? null;
}

/** Withdraws the reference's pending review request, if any. */
async function withdrawPending(tx: TenantTransaction, id: string): Promise<void> {
  await tx
    .update(approvals)
    .set({ status: "withdrawn" })
    .where(
      and(
        eq(approvals.entityType, "design_reference"),
        eq(approvals.entityId, id),
        eq(approvals.status, "pending"),
      ),
    );
}

export interface DesignReferencePatch {
  title?: string;
  url?: string;
  requirementId?: string | null;
  taskId?: string | null;
}

/**
 * Applies `patch` and counts the next version. A new URL sends the reference back to `not_requested` and
 * withdraws a pending review (OQ-157). A patch that changes nothing writes nothing. Null when there is no such
 * reference; a stale `expectedVersion` throws `VersionConflictError`, a link outside the project
 * `DesignReferenceLinkError`.
 */
export async function updateDesignReference(
  tx: TenantTransaction,
  id: string,
  patch: DesignReferencePatch,
  options: { expectedVersion?: number } = {},
): Promise<DesignReference | null> {
  const current = await lockReference(tx, id);
  if (!current) return null;
  if (options.expectedVersion !== undefined && options.expectedVersion !== current.version) {
    throw new VersionConflictError(current);
  }
  const fields = ["title", "url", "requirementId", "taskId"] as const;
  const changed = fields.filter((f) => patch[f] !== undefined && patch[f] !== current[f]);
  if (changed.length === 0) return current;
  await checkLinks(tx, current.projectId, {
    requirementId: changed.includes("requirementId") ? patch.requirementId : null,
    taskId: changed.includes("taskId") ? patch.taskId : null,
  });
  const newUrl = changed.includes("url");
  if (newUrl) await withdrawPending(tx, id);
  const [updated] = await tx
    .update(designReferences)
    .set({
      ...Object.fromEntries(changed.map((f) => [f, patch[f]])),
      ...(newUrl ? { approvalStatus: "not_requested" } : {}),
      version: current.version + 1,
    })
    .where(eq(designReferences.id, id))
    .returning();
  return updated ?? null;
}

/**
 * Asks for a review: the reference becomes `pending` with a pending `approvals` row (OQ-157). Asking again while
 * pending changes nothing (`requested: false`); an approved reference throws `already_decided`. A rejected one may
 * be asked for again. Null when there is no such reference.
 */
export async function requestDesignReview(
  tx: TenantTransaction,
  id: string,
): Promise<{ reference: DesignReference; requested: boolean } | null> {
  const current = await lockReference(tx, id);
  if (!current) return null;
  if (current.approvalStatus === "approved") throw new DesignReferenceStateError("already_decided");
  if (current.approvalStatus === "pending") return { reference: current, requested: false };
  await tx.insert(approvals).values({
    organizationId: current.organizationId,
    projectId: current.projectId,
    entityType: "design_reference",
    entityId: id,
    approvalType: "internal",
    status: "pending",
  });
  const [updated] = await tx
    .update(designReferences)
    .set({ approvalStatus: "pending", version: current.version + 1 })
    .where(eq(designReferences.id, id))
    .returning();
  if (!updated) throw new Error("design reference update returned no row");
  return { reference: updated, requested: true };
}

/**
 * Approves or rejects the pending review, once (OQ-157): decides its `approvals` row and writes the audit entry.
 * Null when there is no such reference; `already_decided` when it is approved or rejected, `not_in_review` when no
 * review was asked for.
 */
export async function decideDesignReference(
  tx: TenantTransaction,
  id: string,
  input: { decision: DesignDecision; comment: string | null; userId: string },
): Promise<DesignReference | null> {
  const current = await lockReference(tx, id);
  if (!current) return null;
  if (current.approvalStatus === "approved" || current.approvalStatus === "rejected") {
    throw new DesignReferenceStateError("already_decided");
  }
  if (current.approvalStatus !== "pending") throw new DesignReferenceStateError("not_in_review");
  const decidedAt = new Date();
  const decided = await tx
    .update(approvals)
    .set({ status: input.decision, approverId: input.userId, decidedAt, comment: input.comment })
    .where(
      and(
        eq(approvals.entityType, "design_reference"),
        eq(approvals.entityId, id),
        eq(approvals.status, "pending"),
      ),
    )
    .returning({ id: approvals.id });
  if (decided.length === 0) {
    await tx.insert(approvals).values({
      organizationId: current.organizationId,
      projectId: current.projectId,
      entityType: "design_reference",
      entityId: id,
      approvalType: "internal",
      status: input.decision,
      approverId: input.userId,
      decidedAt,
      comment: input.comment,
    });
  }
  const [updated] = await tx
    .update(designReferences)
    .set({ approvalStatus: input.decision, version: current.version + 1 })
    .where(eq(designReferences.id, id))
    .returning();
  if (!updated) throw new Error("design reference update returned no row");
  await recordAudit(tx, {
    action: input.decision === "approved" ? "design_reference.approved" : "design_reference.rejected",
    targetType: "design_reference",
    targetId: id,
    projectId: current.projectId,
    before: { version: current.version, approval_status: current.approvalStatus },
    after: { version: updated.version, approval_status: input.decision, comment: input.comment },
  });
  return updated;
}

// ---------------------------------------------------------------------------------------------------------
// Design feedback (OQ-158)

export interface DesignComment {
  id: string;
  author: { id: string; name: string; image: string | null };
  body: string;
  createdAt: Date;
}

const commentColumns = {
  id: designReferenceComments.id,
  author: { id: users.id, name: users.name, image: users.image },
  body: designReferenceComments.body,
  createdAt: designReferenceComments.createdAt,
};

/** One page of the reference's comments, oldest first, and their number. */
export async function listDesignReferenceComments(
  tx: TenantTransaction,
  designReferenceId: string,
  page: { offset?: number; limit?: number } = {},
): Promise<{ items: DesignComment[]; total: number }> {
  const where = eq(designReferenceComments.designReferenceId, designReferenceId);
  const items = await tx
    .select(commentColumns)
    .from(designReferenceComments)
    .innerJoin(users, eq(users.id, designReferenceComments.authorId))
    .where(where)
    .orderBy(asc(designReferenceComments.createdAt), asc(designReferenceComments.id))
    .offset(page.offset ?? 0)
    .limit(page.limit ?? 50);
  const [counted] = await tx.select({ total: count() }).from(designReferenceComments).where(where);
  return { items, total: counted?.total ?? 0 };
}

export async function addDesignReferenceComment(
  tx: TenantTransaction,
  reference: Pick<DesignReference, "id" | "projectId" | "organizationId">,
  authorId: string,
  body: string,
): Promise<DesignComment> {
  const [row] = await tx
    .insert(designReferenceComments)
    .values({
      organizationId: reference.organizationId,
      projectId: reference.projectId,
      designReferenceId: reference.id,
      authorId,
      body,
    })
    .returning({ id: designReferenceComments.id });
  if (!row) throw new Error("comment insert returned no row");
  const [comment] = await tx
    .select(commentColumns)
    .from(designReferenceComments)
    .innerJoin(users, eq(users.id, designReferenceComments.authorId))
    .where(eq(designReferenceComments.id, row.id));
  return comment as DesignComment;
}
