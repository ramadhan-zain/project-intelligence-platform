// Change requests and approvals (T-081, FR-5.8, FR-5.9, FR-2.9, BR-011, AC-24; OQ-176 – OQ-178). A change request
// asks to change a requirement that has an approved version: its reason, impact and the content it proposes.
// Submitting it opens an internal approval; approving it makes the proposed content the requirement's next version,
// approved, and keeps every version before (FR-5.9). Approvals are also asked of the project's organization for a
// requirement version, or of a client organization (through a share) for a requirement version, a change request or
// a deliverable (a milestone). Every decision is audited (OQ-030). A client's writes run in `withShare`: its own
// organization's transaction, where the `share_insert` / `share_update` policies (migration 0034) let it write
// exactly these rows of the shared project, audited in the project's organization.
import { and, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import { approvals, changeRequests, requirements, requirementVersions } from "./schema/collaboration.js";
import { milestones } from "./schema/tasks.js";
import { type TenantTransaction, withUser } from "./tenant.js";
import type { Database } from "./types.js";

export type ChangeRequest = typeof changeRequests.$inferSelect;
export type Approval = typeof approvals.$inferSelect;

/** Requirement content a change request proposes; keys as the REST API names them. */
export interface ProposedChange {
  title?: string;
  description?: string;
  acceptance_criteria?: string;
  priority?: string | null;
}

export interface ImpactEntry {
  entity_type: string;
  entity_id?: string;
  note?: string;
}

/** Who wrote: a person over REST, an agent over MCP, or a client through a share. */
export type ChangeRequestOrigin = "user" | "agent" | "share";

/**
 * A step the workflow does not allow (OQ-176, OQ-177):
 * `not_approved` — the requirement has no approved version to change;
 * `not_open` — the change request or approval is decided or withdrawn already;
 * `not_submitted` — a decision on a draft;
 * `already_decided` — a decision on a decided change request or approval;
 * `nothing_proposed` — approving a change request that proposes no content;
 * `version_superseded` — the requirement moved past the version the proposal starts from;
 * `already_requested` — the same approval is pending already.
 */
export class ChangeRequestStateError extends Error {
  constructor(
    readonly reason:
      | "not_approved"
      | "not_open"
      | "not_submitted"
      | "already_decided"
      | "nothing_proposed"
      | "version_superseded"
      | "already_requested",
  ) {
    super(reason);
    this.name = "ChangeRequestStateError";
  }
}

async function scope(db: Database, userId: string, fn: "change_request" | "approval", id: string) {
  const rows = await withUser(db, userId, (tx) =>
    fn === "change_request"
      ? tx.execute(sql`select organization_id, project_id from app.find_change_request_scope(${id})`)
      : tx.execute(sql`select organization_id, project_id from app.find_approval_scope(${id})`),
  );
  const row = rows[0] as { organization_id: string; project_id: string } | undefined;
  return row ? { orgId: row.organization_id, projectId: row.project_id } : null;
}

/** The organization and project of a change request, for an active member of its organization. */
export function findChangeRequestScope(db: Database, userId: string, changeRequestId: string) {
  return scope(db, userId, "change_request", changeRequestId);
}

/** The organization and project of an approval, for an active member of its organization. */
export function findApprovalScope(db: Database, userId: string, approvalId: string) {
  return scope(db, userId, "approval", approvalId);
}

/** Drops absent keys; null when nothing is proposed. */
function normalizeProposed(p: ProposedChange | null | undefined): ProposedChange | null {
  if (!p) return null;
  const out: ProposedChange = {};
  if (p.title !== undefined) out.title = p.title;
  if (p.description !== undefined) out.description = p.description;
  if (p.acceptance_criteria !== undefined) out.acceptance_criteria = p.acceptance_criteria;
  if (p.priority !== undefined) out.priority = p.priority;
  return Object.keys(out).length > 0 ? out : null;
}

const auditView = (c: ChangeRequest) => ({
  code: c.code,
  requirement_id: c.requirementId,
  status: c.status,
  created_via: c.createdVia,
});

/** Opens the internal approval of a submitted change request: what the managers decide (notified, OQ-170). */
async function openDecision(tx: TenantTransaction, c: ChangeRequest): Promise<void> {
  await tx.insert(approvals).values({
    organizationId: c.organizationId,
    projectId: c.projectId,
    entityType: "change_request",
    entityId: c.id,
    approvalType: "internal",
    status: "pending",
  });
}

export interface NewChangeRequest {
  /** The project's organization. */
  organizationId: string;
  projectId: string;
  requirementId: string;
  title: string;
  description: string;
  reason: string;
  impact: ImpactEntry[];
  proposed?: ProposedChange | null;
  /** Submit at once (a client's always is). */
  submit: boolean;
  via: ChangeRequestOrigin;
}

/**
 * Creates the project's next `CR-<n>` against a requirement of the project that has an approved version. Null
 * when the requirement is not in the project (or not visible); throws `ChangeRequestStateError("not_approved")`
 * without an approved version. Audited (`change_request.created`, and `.submitted` when submitted at once); an
 * agent's is audited with actor type `agent`; a client's in the project's organization.
 */
export async function createChangeRequest(
  tx: TenantTransaction,
  input: NewChangeRequest,
): Promise<ChangeRequest | null> {
  const [requirement] = await tx
    .select({ id: requirements.id, version: requirements.version })
    .from(requirements)
    .where(and(eq(requirements.id, input.requirementId), eq(requirements.projectId, input.projectId)));
  if (!requirement) return null;
  const [approved] = await tx
    .select({ version: requirementVersions.version })
    .from(requirementVersions)
    .where(
      and(
        eq(requirementVersions.requirementId, requirement.id),
        eq(requirementVersions.approvalStatus, "approved"),
      ),
    )
    .limit(1);
  if (!approved) throw new ChangeRequestStateError("not_approved");

  const codeRows = (await tx.execute(
    sql`select app.next_change_request_code(${input.projectId}) as code`,
  )) as unknown as { code: string }[];
  const code = codeRows[0]?.code;
  if (!code) throw new Error("no change request code");
  const status = input.submit ? "submitted" : "draft";
  const [created] = await tx
    .insert(changeRequests)
    .values({
      organizationId: input.organizationId,
      projectId: input.projectId,
      code,
      requirementId: requirement.id,
      title: input.title,
      description: input.description,
      reason: input.reason,
      impact: input.impact,
      proposed: normalizeProposed(input.proposed),
      baseVersion: requirement.version,
      status,
      createdVia: input.via,
    })
    .returning();
  if (!created) throw new Error("change request insert returned no row");

  const audit = {
    targetType: "change_request",
    targetId: created.id,
    projectId: created.projectId,
    ...(input.via === "agent" ? { actorType: "agent" as const } : {}),
    ...(input.via === "share" ? { organization: "share" as const } : {}),
  };
  await recordAudit(tx, { ...audit, action: "change_request.created", after: auditView(created) });
  if (input.submit) {
    await openDecision(tx, created);
    await recordAudit(tx, {
      ...audit,
      action: "change_request.submitted",
      before: { status: "draft" },
      after: { status: "submitted" },
    });
  }
  return created;
}

async function lockChangeRequest(tx: TenantTransaction, id: string): Promise<ChangeRequest | null> {
  const [row] = await tx.select().from(changeRequests).where(eq(changeRequests.id, id)).for("update");
  return row ?? null;
}

const OPEN_STATUSES = ["draft", "submitted"];

export interface ChangeRequestPatch {
  title?: string;
  description?: string;
  reason?: string;
  impact?: ImpactEntry[];
  /** Replaces the proposal and starts it from the requirement's latest version again. */
  proposed?: ProposedChange | null;
}

/** Edits a draft or submitted change request; null when there is none. Not audited (OQ-030 lists decisions). */
export async function updateChangeRequest(
  tx: TenantTransaction,
  id: string,
  patch: ChangeRequestPatch,
): Promise<ChangeRequest | null> {
  const current = await lockChangeRequest(tx, id);
  if (!current) return null;
  if (!OPEN_STATUSES.includes(current.status)) throw new ChangeRequestStateError("not_open");
  const set: Partial<typeof changeRequests.$inferInsert> = {};
  if (patch.title !== undefined) set.title = patch.title;
  if (patch.description !== undefined) set.description = patch.description;
  if (patch.reason !== undefined) set.reason = patch.reason;
  if (patch.impact !== undefined) set.impact = patch.impact;
  if (patch.proposed !== undefined) {
    set.proposed = normalizeProposed(patch.proposed);
    if (current.requirementId) {
      const [r] = await tx
        .select({ version: requirements.version })
        .from(requirements)
        .where(eq(requirements.id, current.requirementId));
      if (r) set.baseVersion = r.version;
    }
  }
  if (Object.keys(set).length === 0) return current;
  const [updated] = await tx.update(changeRequests).set(set).where(eq(changeRequests.id, id)).returning();
  return updated ?? null;
}

/** Submits a draft: opens its internal approval; audited. Null when there is none. */
export async function submitChangeRequest(tx: TenantTransaction, id: string): Promise<ChangeRequest | null> {
  const current = await lockChangeRequest(tx, id);
  if (!current) return null;
  if (current.status !== "draft") throw new ChangeRequestStateError("not_open");
  const [updated] = await tx
    .update(changeRequests)
    .set({ status: "submitted" })
    .where(eq(changeRequests.id, id))
    .returning();
  if (!updated) throw new Error("change request update returned no row");
  await openDecision(tx, updated);
  await recordAudit(tx, {
    action: "change_request.submitted",
    targetType: "change_request",
    targetId: id,
    projectId: updated.projectId,
    before: { status: "draft" },
    after: { status: "submitted" },
  });
  return updated;
}

/** Withdraws a draft or submitted change request and its pending approvals; audited. Null when there is none. */
export async function withdrawChangeRequest(
  tx: TenantTransaction,
  id: string,
): Promise<ChangeRequest | null> {
  const current = await lockChangeRequest(tx, id);
  if (!current) return null;
  if (!OPEN_STATUSES.includes(current.status)) throw new ChangeRequestStateError("not_open");
  const [updated] = await tx
    .update(changeRequests)
    .set({ status: "withdrawn" })
    .where(eq(changeRequests.id, id))
    .returning();
  if (!updated) throw new Error("change request update returned no row");
  await tx
    .update(approvals)
    .set({ status: "withdrawn" })
    .where(
      and(
        eq(approvals.entityType, "change_request"),
        eq(approvals.entityId, id),
        eq(approvals.status, "pending"),
      ),
    );
  await recordAudit(tx, {
    action: "change_request.withdrawn",
    targetType: "change_request",
    targetId: id,
    projectId: updated.projectId,
    before: { status: current.status },
    after: { status: "withdrawn" },
  });
  return updated;
}

/**
 * Approves or rejects a submitted change request (OQ-177). Approving writes the proposed content over the
 * requirement's latest as its next version, approved by `userId` and linked to the change request; the
 * requirement follows it and every version before stays as it was (FR-5.9, BR-011). The decision settles the
 * change request's internal approval and is audited (`change_request.approved` / `.rejected`). Rejecting changes
 * nothing of the requirement. Null when there is no such change request.
 */
export async function decideChangeRequest(
  tx: TenantTransaction,
  id: string,
  input: { decision: "approved" | "rejected"; comment: string | null; userId: string },
): Promise<{ changeRequest: ChangeRequest; requirementVersion: number | null } | null> {
  const current = await lockChangeRequest(tx, id);
  if (!current) return null;
  if (current.status === "draft") throw new ChangeRequestStateError("not_submitted");
  if (current.status === "approved" || current.status === "rejected" || current.status === "implemented") {
    throw new ChangeRequestStateError("already_decided");
  }
  if (current.status !== "submitted") throw new ChangeRequestStateError("not_open");

  const approved = input.decision === "approved";
  const decidedAt = new Date();
  let requirementVersion: number | null = null;
  if (approved) {
    const proposed = normalizeProposed(current.proposed as ProposedChange | null);
    if (!proposed || !current.requirementId) throw new ChangeRequestStateError("nothing_proposed");
    const [requirement] = await tx
      .select()
      .from(requirements)
      .where(eq(requirements.id, current.requirementId))
      .for("update");
    if (!requirement) throw new ChangeRequestStateError("not_approved");
    if (current.baseVersion !== null && requirement.version !== current.baseVersion) {
      throw new ChangeRequestStateError("version_superseded");
    }
    const next = {
      title: proposed.title ?? requirement.title,
      description: proposed.description ?? requirement.description,
      acceptanceCriteria: proposed.acceptance_criteria ?? requirement.acceptanceCriteria,
      priority: proposed.priority !== undefined ? proposed.priority : requirement.priority,
    };
    requirementVersion = requirement.version + 1;
    await tx
      .update(requirements)
      .set({ ...next, version: requirementVersion, status: "approved", approvalStatus: "approved" })
      .where(eq(requirements.id, requirement.id));
    await tx.insert(requirementVersions).values({
      organizationId: requirement.organizationId,
      projectId: requirement.projectId,
      requirementId: requirement.id,
      version: requirementVersion,
      ...next,
      status: "approved",
      approvalStatus: "approved",
      approvedBy: input.userId,
      approvedAt: decidedAt,
      changeRequestId: current.id,
    });
  }

  const [updated] = await tx
    .update(changeRequests)
    .set({ status: input.decision })
    .where(eq(changeRequests.id, id))
    .returning();
  if (!updated) throw new Error("change request update returned no row");
  const settled = await tx
    .update(approvals)
    .set({ status: input.decision, approverId: input.userId, decidedAt, comment: input.comment })
    .where(
      and(
        eq(approvals.entityType, "change_request"),
        eq(approvals.entityId, id),
        eq(approvals.approvalType, "internal"),
        eq(approvals.status, "pending"),
      ),
    )
    .returning({ id: approvals.id });
  if (settled.length === 0) {
    await tx.insert(approvals).values({
      organizationId: current.organizationId,
      projectId: current.projectId,
      entityType: "change_request",
      entityId: id,
      approvalType: "internal",
      status: input.decision,
      approverId: input.userId,
      decidedAt,
      comment: input.comment,
    });
  }
  await recordAudit(tx, {
    action: approved ? "change_request.approved" : "change_request.rejected",
    targetType: "change_request",
    targetId: id,
    projectId: updated.projectId,
    before: { status: current.status },
    after: {
      status: input.decision,
      comment: input.comment,
      requirement_id: current.requirementId,
      requirement_version: requirementVersion,
    },
  });
  return { changeRequest: updated, requirementVersion };
}

// ---------------------------------------------------------------------------------------------------------
// Reads

export interface ChangeRequestView {
  changeRequest: ChangeRequest;
  requirement: { id: string; code: string; title: string } | null;
  createdBy: { id: string; name: string } | null;
  /** The internal decision, once taken. */
  decision: {
    status: string;
    by: { id: string; name: string } | null;
    at: Date;
    comment: string | null;
  } | null;
  /** The requirement version an approval made. */
  resultingVersion: number | null;
}

const crColumns = {
  changeRequest: changeRequests,
  requirementCode: requirements.code,
  requirementTitle: requirements.title,
  creatorName: sql<string | null>`(select u.name from users u where u.id = "change_requests"."created_by")`,
  decision: sql<Record<string, unknown> | null>`(select jsonb_build_object('status', a.status,
      'approver_id', a.approver_id, 'approver_name', u.name, 'decided_at', a.decided_at, 'comment', a.comment)
    from approvals a left join users u on u.id = a.approver_id
    where a.entity_type = 'change_request' and a.entity_id = "change_requests"."id"
      and a.approval_type = 'internal' and a.status in ('approved', 'rejected')
    order by a.decided_at desc limit 1)`,
  resultingVersion: sql<number | null>`(select v.version from requirement_versions v
    where v.change_request_id = "change_requests"."id" limit 1)`,
};

function toCrView(row: {
  changeRequest: ChangeRequest;
  requirementCode: string | null;
  requirementTitle: string | null;
  creatorName: string | null;
  decision: Record<string, unknown> | null;
  resultingVersion: number | null;
}): ChangeRequestView {
  const c = row.changeRequest;
  const d = row.decision;
  return {
    changeRequest: c,
    requirement:
      c.requirementId && row.requirementCode !== null
        ? { id: c.requirementId, code: row.requirementCode, title: row.requirementTitle ?? "" }
        : null,
    createdBy: c.createdBy && row.creatorName ? { id: c.createdBy, name: row.creatorName } : null,
    decision: d
      ? {
          status: d.status as string,
          by: d.approver_id ? { id: d.approver_id as string, name: (d.approver_name as string) ?? "" } : null,
          at: new Date(d.decided_at as string),
          comment: (d.comment as string | null) ?? null,
        }
      : null,
    resultingVersion: row.resultingVersion,
  };
}

export interface ChangeRequestFilter {
  statuses?: string[];
  requirementId?: string;
  offset?: number;
  limit?: number;
}

/** The project's change requests, latest change first, with the total. */
export async function listChangeRequests(
  tx: TenantTransaction,
  projectId: string,
  filter: ChangeRequestFilter = {},
): Promise<{ items: ChangeRequestView[]; total: number }> {
  const conditions: (SQL | undefined)[] = [eq(changeRequests.projectId, projectId)];
  if (filter.statuses?.length) conditions.push(inArray(changeRequests.status, filter.statuses));
  if (filter.requirementId) conditions.push(eq(changeRequests.requirementId, filter.requirementId));
  const where = and(...conditions);
  const rows = await tx
    .select(crColumns)
    .from(changeRequests)
    .leftJoin(requirements, eq(requirements.id, changeRequests.requirementId))
    .where(where)
    .orderBy(desc(changeRequests.updatedAt), desc(changeRequests.id))
    .offset(filter.offset ?? 0)
    .limit(filter.limit ?? 50);
  const [counted] = await tx.select({ total: sql<number>`count(*)::int` }).from(changeRequests).where(where);
  return { items: rows.map(toCrView), total: counted?.total ?? 0 };
}

export async function getChangeRequestView(
  tx: TenantTransaction,
  id: string,
): Promise<ChangeRequestView | null> {
  const [row] = await tx
    .select(crColumns)
    .from(changeRequests)
    .leftJoin(requirements, eq(requirements.id, changeRequests.requirementId))
    .where(eq(changeRequests.id, id));
  return row ? toCrView(row) : null;
}

// ---------------------------------------------------------------------------------------------------------
// Approvals asked of the organization or of a client (OQ-177)

export type ApprovalEntityType = "requirement" | "change_request" | "deliverable";

export interface ApprovalRequest {
  organizationId: string;
  projectId: string;
  entityType: ApprovalEntityType;
  entityId: string;
  approvalType: "internal" | "client";
}

/**
 * Asks for an approval: of a requirement's latest version, of a submitted change request, or of a deliverable (a
 * milestone of the project). An internal approval of a requirement marks the version `pending` and the
 * requirement `in_review`; a client approval changes nothing of what it names. Null when the entity is not in the
 * project. Throws `ChangeRequestStateError`: `already_decided` (the requirement version was decided),
 * `not_submitted` (a draft change request), `not_open` (a decided or withdrawn one), `already_requested` (the same
 * approval is pending). Audited (`approval.requested`).
 */
export async function requestApproval(
  tx: TenantTransaction,
  input: ApprovalRequest,
): Promise<Approval | null> {
  let entityVersion: number | null = null;
  if (input.entityType === "requirement") {
    const [r] = await tx
      .select()
      .from(requirements)
      .where(and(eq(requirements.id, input.entityId), eq(requirements.projectId, input.projectId)))
      .for("update");
    if (!r) return null;
    entityVersion = r.version;
    if (input.approvalType === "internal" && r.approvalStatus !== "not_requested") {
      throw new ChangeRequestStateError(
        r.approvalStatus === "pending" ? "already_requested" : "already_decided",
      );
    }
  } else if (input.entityType === "change_request") {
    const [c] = await tx
      .select({ status: changeRequests.status })
      .from(changeRequests)
      .where(and(eq(changeRequests.id, input.entityId), eq(changeRequests.projectId, input.projectId)));
    if (!c) return null;
    if (c.status === "draft") throw new ChangeRequestStateError("not_submitted");
    if (c.status !== "submitted") throw new ChangeRequestStateError("not_open");
  } else {
    const [m] = await tx
      .select({ id: milestones.id })
      .from(milestones)
      .where(and(eq(milestones.id, input.entityId), eq(milestones.projectId, input.projectId)));
    if (!m) return null;
  }

  const [pending] = await tx
    .select({ id: approvals.id })
    .from(approvals)
    .where(
      and(
        eq(approvals.entityType, input.entityType),
        eq(approvals.entityId, input.entityId),
        eq(approvals.approvalType, input.approvalType),
        eq(approvals.status, "pending"),
        entityVersion === null ? undefined : eq(approvals.entityVersion, entityVersion),
      ),
    )
    .limit(1);
  if (pending) throw new ChangeRequestStateError("already_requested");

  if (input.entityType === "requirement" && input.approvalType === "internal" && entityVersion !== null) {
    await tx
      .update(requirementVersions)
      .set({ approvalStatus: "pending" })
      .where(
        and(
          eq(requirementVersions.requirementId, input.entityId),
          eq(requirementVersions.version, entityVersion),
        ),
      );
    await tx
      .update(requirements)
      .set({ approvalStatus: "pending", status: "in_review" })
      .where(eq(requirements.id, input.entityId));
  }
  const [created] = await tx
    .insert(approvals)
    .values({
      organizationId: input.organizationId,
      projectId: input.projectId,
      entityType: input.entityType,
      entityId: input.entityId,
      entityVersion,
      approvalType: input.approvalType,
      status: "pending",
    })
    .returning();
  if (!created) throw new Error("approval insert returned no row");
  await recordAudit(tx, {
    action: "approval.requested",
    targetType: "approval",
    targetId: created.id,
    projectId: created.projectId,
    after: {
      entity_type: created.entityType,
      entity_id: created.entityId,
      entity_version: created.entityVersion,
      approval_type: created.approvalType,
    },
  });
  return created;
}

async function lockApproval(tx: TenantTransaction, projectId: string, id: string): Promise<Approval | null> {
  const [row] = await tx
    .select()
    .from(approvals)
    .where(and(eq(approvals.id, id), eq(approvals.projectId, projectId)))
    .for("update");
  return row ?? null;
}

/**
 * Withdraws a pending approval request; an internal one of a requirement puts its version back to
 * `not_requested`. The internal approval of a submitted change request is withdrawn with the change request, not
 * here (`not_open`). Audited (`approval.withdrawn`). Null when there is none.
 */
export async function withdrawApproval(
  tx: TenantTransaction,
  projectId: string,
  id: string,
): Promise<Approval | null> {
  const current = await lockApproval(tx, projectId, id);
  if (!current) return null;
  if (current.status !== "pending") throw new ChangeRequestStateError("not_open");
  if (current.entityType === "change_request" && current.approvalType === "internal") {
    throw new ChangeRequestStateError("not_open");
  }
  const [updated] = await tx
    .update(approvals)
    .set({ status: "withdrawn" })
    .where(eq(approvals.id, id))
    .returning();
  if (!updated) throw new Error("approval update returned no row");
  if (current.entityType === "requirement" && current.approvalType === "internal" && current.entityVersion) {
    await tx
      .update(requirementVersions)
      .set({ approvalStatus: "not_requested" })
      .where(
        and(
          eq(requirementVersions.requirementId, current.entityId),
          eq(requirementVersions.version, current.entityVersion),
          eq(requirementVersions.approvalStatus, "pending"),
        ),
      );
    await tx
      .update(requirements)
      .set({ approvalStatus: "not_requested", status: "draft" })
      .where(
        and(
          eq(requirements.id, current.entityId),
          eq(requirements.version, current.entityVersion),
          eq(requirements.approvalStatus, "pending"),
        ),
      );
  }
  await recordAudit(tx, {
    action: "approval.withdrawn",
    targetType: "approval",
    targetId: id,
    projectId: updated.projectId,
    before: { status: "pending" },
    after: { status: "withdrawn", entity_type: updated.entityType, entity_id: updated.entityId },
  });
  return updated;
}

/**
 * A client decides a pending approval asked of it (OQ-177, OQ-178); run in `withShare`. The decision is the
 * client's sign-off: it changes nothing of the requirement or change request it names. Audited in the project's
 * organization (`approval.approved` / `.rejected`) with the client as its author. Null when there is no such
 * client approval in the project.
 */
export async function decideClientApproval(
  tx: TenantTransaction,
  projectId: string,
  id: string,
  input: { decision: "approved" | "rejected"; comment: string | null; userId: string },
): Promise<Approval | null> {
  // A plain read: a decided approval is past the client's `share_update` policy, so `FOR UPDATE` would hide it.
  const [current] = await tx
    .select()
    .from(approvals)
    .where(and(eq(approvals.id, id), eq(approvals.projectId, projectId)));
  if (current?.approvalType !== "client") return null;
  if (current.status === "approved" || current.status === "rejected") {
    throw new ChangeRequestStateError("already_decided");
  }
  if (current.status !== "pending") throw new ChangeRequestStateError("not_open");
  // Decided once: the update only takes a row still pending.
  const [updated] = await tx
    .update(approvals)
    .set({ status: input.decision, approverId: input.userId, decidedAt: new Date(), comment: input.comment })
    .where(and(eq(approvals.id, id), eq(approvals.status, "pending")))
    .returning();
  if (!updated) throw new ChangeRequestStateError("already_decided");
  await recordAudit(tx, {
    action: input.decision === "approved" ? "approval.approved" : "approval.rejected",
    targetType: "approval",
    targetId: id,
    projectId,
    organization: "share",
    before: { status: "pending" },
    after: {
      status: input.decision,
      comment: input.comment,
      entity_type: updated.entityType,
      entity_id: updated.entityId,
      entity_version: updated.entityVersion,
    },
  });
  return updated;
}

export interface ApprovalView {
  approval: Approval;
  /** What the approval is about: a requirement (`code`), a change request (`code`) or a milestone. */
  target: { code: string | null; title: string };
  requestedBy: { id: string; name: string } | null;
  approver: { id: string; name: string } | null;
}

const approvalColumns = {
  approval: approvals,
  targetCode: sql<string | null>`coalesce(
    (select q.code from requirements q where q.id = "approvals"."entity_id"),
    (select c.code from change_requests c where c.id = "approvals"."entity_id"))`,
  targetTitle: sql<string | null>`coalesce(
    (select q.title from requirements q where q.id = "approvals"."entity_id"),
    (select c.title from change_requests c where c.id = "approvals"."entity_id"),
    (select m.name from milestones m where m.id = "approvals"."entity_id"),
    (select d.title from design_references d where d.id = "approvals"."entity_id"))`,
  requesterName: sql<string | null>`(select u.name from users u where u.id = "approvals"."requested_by")`,
  approverName: sql<string | null>`(select u.name from users u where u.id = "approvals"."approver_id")`,
};

function toApprovalView(row: {
  approval: Approval;
  targetCode: string | null;
  targetTitle: string | null;
  requesterName: string | null;
  approverName: string | null;
}): ApprovalView {
  const a = row.approval;
  return {
    approval: a,
    target: { code: row.targetCode, title: row.targetTitle ?? "" },
    requestedBy: a.requestedBy && row.requesterName ? { id: a.requestedBy, name: row.requesterName } : null,
    approver: a.approverId ? { id: a.approverId, name: row.approverName ?? "" } : null,
  };
}

export interface ApprovalFilter {
  statuses?: string[];
  approvalTypes?: string[];
  entityTypes?: string[];
  entityId?: string;
  offset?: number;
  limit?: number;
}

/** The project's approvals, newest first, with the total. */
export async function listApprovals(
  tx: TenantTransaction,
  projectId: string,
  filter: ApprovalFilter = {},
): Promise<{ items: ApprovalView[]; total: number }> {
  const conditions: (SQL | undefined)[] = [eq(approvals.projectId, projectId)];
  if (filter.statuses?.length) conditions.push(inArray(approvals.status, filter.statuses));
  if (filter.approvalTypes?.length) conditions.push(inArray(approvals.approvalType, filter.approvalTypes));
  if (filter.entityTypes?.length) conditions.push(inArray(approvals.entityType, filter.entityTypes));
  if (filter.entityId) conditions.push(eq(approvals.entityId, filter.entityId));
  const where = and(...conditions);
  const rows = await tx
    .select(approvalColumns)
    .from(approvals)
    .where(where)
    .orderBy(desc(approvals.createdAt), desc(approvals.id))
    .offset(filter.offset ?? 0)
    .limit(filter.limit ?? 50);
  const [counted] = await tx.select({ total: sql<number>`count(*)::int` }).from(approvals).where(where);
  return { items: rows.map(toApprovalView), total: counted?.total ?? 0 };
}

export async function getApprovalView(tx: TenantTransaction, id: string): Promise<ApprovalView | null> {
  const [row] = await tx.select(approvalColumns).from(approvals).where(eq(approvals.id, id));
  return row ? toApprovalView(row) : null;
}

// ---------------------------------------------------------------------------------------------------------
// Portal reads: run inside `withShare`; RLS shows only what a share with `approval` may read (OQ-178).

export interface PortalRequirement {
  id: string;
  code: string;
  /** The latest approved version, or the version a pending client approval names. */
  version: number;
  title: string;
  description: string;
  acceptanceCriteria: string;
  priority: string | null;
  approvedAt: Date | null;
}

/** The requirements a client reads: each at its latest approved version, by code. */
export async function listPortalRequirements(
  tx: TenantTransaction,
  projectId: string,
): Promise<PortalRequirement[]> {
  const rows = (await tx.execute(sql`
    select distinct on (r.id) r.id, r.code, v.version, v.title, v.description, v.acceptance_criteria,
      v.priority, v.approved_at
    from requirements r
    join requirement_versions v on v.requirement_id = r.id and v.approval_status = 'approved'
    where r.project_id = ${projectId}
    order by r.id, v.version desc`)) as unknown as Record<string, unknown>[];
  return rows
    .map((r) => ({
      id: r.id as string,
      code: r.code as string,
      version: r.version as number,
      title: r.title as string,
      description: r.description as string,
      acceptanceCriteria: r.acceptance_criteria as string,
      priority: (r.priority as string | null) ?? null,
      approvedAt: r.approved_at ? new Date(r.approved_at as string) : null,
    }))
    .sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
}

export interface PortalApproval {
  id: string;
  entityType: string;
  entityVersion: number | null;
  status: string;
  createdAt: Date;
  decidedAt: Date | null;
  comment: string | null;
  /** The requirement version asked about. */
  requirement: Omit<PortalRequirement, "approvedAt"> | null;
  changeRequest: {
    id: string;
    code: string;
    title: string;
    description: string;
    reason: string;
    proposed: ProposedChange | null;
    status: string;
  } | null;
  milestone: { id: string; name: string; status: string } | null;
}

/** One approval asked of the client, with what it is about. Null when the share does not show it. */
export async function getPortalApproval(
  tx: TenantTransaction,
  projectId: string,
  id: string,
): Promise<PortalApproval | null> {
  const [a] = await tx
    .select()
    .from(approvals)
    .where(
      and(eq(approvals.id, id), eq(approvals.projectId, projectId), eq(approvals.approvalType, "client")),
    );
  if (!a) return null;
  let requirement: PortalApproval["requirement"] = null;
  let changeRequest: PortalApproval["changeRequest"] = null;
  let milestone: PortalApproval["milestone"] = null;
  if (a.entityType === "requirement" && a.entityVersion !== null) {
    const [v] = await tx
      .select({
        version: requirementVersions.version,
        title: requirementVersions.title,
        description: requirementVersions.description,
        acceptanceCriteria: requirementVersions.acceptanceCriteria,
        priority: requirementVersions.priority,
        code: requirements.code,
      })
      .from(requirementVersions)
      .innerJoin(requirements, eq(requirements.id, requirementVersions.requirementId))
      .where(
        and(
          eq(requirementVersions.requirementId, a.entityId),
          eq(requirementVersions.version, a.entityVersion),
        ),
      );
    if (v) requirement = { id: a.entityId, ...v };
  } else if (a.entityType === "change_request") {
    const [c] = await tx
      .select({
        id: changeRequests.id,
        code: changeRequests.code,
        title: changeRequests.title,
        description: changeRequests.description,
        reason: changeRequests.reason,
        proposed: changeRequests.proposed,
        status: changeRequests.status,
      })
      .from(changeRequests)
      .where(eq(changeRequests.id, a.entityId));
    if (c) changeRequest = { ...c, proposed: normalizeProposed(c.proposed as ProposedChange | null) };
  } else if (a.entityType === "deliverable") {
    const [m] = await tx
      .select({ id: milestones.id, name: milestones.name, status: milestones.status })
      .from(milestones)
      .where(eq(milestones.id, a.entityId));
    milestone = m ?? null;
  }
  return {
    id: a.id,
    entityType: a.entityType,
    entityVersion: a.entityVersion,
    status: a.status,
    createdAt: a.createdAt,
    decidedAt: a.decidedAt,
    comment: a.comment,
    requirement,
    changeRequest,
    milestone,
  };
}
