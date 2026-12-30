// Change requests and approvals (T-081, FR-5.8, FR-5.9, FR-2.9, BR-011, AC-24; OQ-176 – OQ-178). Reading needs
// `requirement.read`; raising, editing, submitting and withdrawing a change request need `change_request.create`;
// deciding one needs `approval.decide` on a change request; asking for and withdrawing an approval needs
// `project.manage`. A record the caller may not read is `404`, whether or not it exists. Approving a change request
// makes the requirement's next version, sent as `requirement.approved` (`change: updated`).
//
// The portal routes serve a client: `requireShare` reads the live share on every request, and its writes run in
// its own organization's transaction (`withShare`), where the `share_insert` / `share_update` policies admit
// exactly a change request, its approval request and a decision of a client approval (migration 0034). A share
// without `approval`, or `read_only`, is `403`; a revoked share `404` (AC-28).
import {
  type Approval as ApprovalBody,
  type ChangeRequest as ChangeRequestBody,
  createChangeRequestRoute,
  createPortalChangeRequestRoute,
  decideChangeRequestRoute,
  decidePortalApprovalRoute,
  getChangeRequestRoute,
  getPortalApprovalRoute,
  type ImpactEntry,
  listApprovalsRoute,
  listChangeRequestsRoute,
  listPortalRequirementsRoute,
  type PortalApproval as PortalApprovalBody,
  type PortalRequirement as PortalRequirementBody,
  type ProposedChange,
  requestApprovalRoute,
  submitChangeRequestRoute,
  updateChangeRequestRoute,
  withdrawApprovalRoute,
  withdrawChangeRequestRoute,
} from "@pip/contracts";
import {
  type ApprovalView,
  ChangeRequestStateError,
  type ChangeRequestView,
  createChangeRequest,
  type Database,
  decideChangeRequest,
  decideClientApproval,
  findApprovalScope,
  findChangeRequestScope,
  getApprovalView,
  getChangeRequestView,
  getPortalApproval,
  listApprovals,
  listChangeRequests,
  listPortalRequirements,
  notifyProjectChange,
  type PortalApproval,
  requestApproval,
  submitChangeRequest,
  type TenantTransaction,
  updateChangeRequest,
  withdrawApproval,
  withdrawChangeRequest,
  withShare,
  withTenant,
} from "@pip/db";
import { can } from "@pip/domain";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { decodeCursor, nextCursor } from "../lib/http.js";
import { type ProjectStanding, requireProject, requireShare, type ShareStanding } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";

export interface ChangeRequestDeps {
  db: Database;
}

const CREATE_REFUSAL = "Only owners, admins and the project's managers raise and change change requests";
const DECIDE_REFUSAL = "Your project role does not allow deciding change requests";
const REQUEST_REFUSAL = "Only owners, admins and the project's managers ask for approvals";
const PORTAL_REFUSAL = "This share does not let your organization approve or raise change requests";

type Priority = PortalRequirementBody["priority"];
const iso = (d: Date) => d.toISOString();
const isoOrNull = (d: Date | null) => (d ? d.toISOString() : null);
const tenant = (principal: Principal, orgId: string) => ({ orgId, userId: principal.userId });
const changeRequestNotFound = () => new HttpError("not_found", "Change request not found");
const approvalNotFound = () => new HttpError("not_found", "Approval not found");
const requirementNotFound = () =>
  new HttpError("not_found", "Requirement not found", {
    issues: [{ field: "body.requirement_id", message: "No such requirement in this project" }],
  });

const STATE_MESSAGES: Record<ChangeRequestStateError["reason"], string> = {
  not_approved: "The requirement has no approved version to change",
  not_open: "It was decided or withdrawn already",
  not_submitted: "Submit the change request before deciding it",
  already_decided: "It was approved or rejected already",
  nothing_proposed: "The change request proposes no requirement content: edit its proposal first",
  version_superseded: "The requirement changed since the proposal was made: edit the proposal again",
  already_requested: "This approval is asked for already",
};

function stateError(err: unknown): unknown {
  return err instanceof ChangeRequestStateError ? new HttpError(err.reason, STATE_MESSAGES[err.reason]) : err;
}

/** Runs `fn`, turning a workflow refusal into its `409`. */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw stateError(err);
  }
}

const OPEN = new Set(["draft", "submitted"]);

function toChangeRequestBody(v: ChangeRequestView, s: ProjectStanding): ChangeRequestBody {
  const c = v.changeRequest;
  const edit = can(s.actor, "change_request.create", s.resource);
  const decide = can(s.actor, "approval.decide", { ...s.resource, approvalTarget: "change_request" });
  return {
    id: c.id,
    project_id: c.projectId,
    code: c.code,
    requirement: v.requirement,
    title: c.title,
    description: c.description,
    reason: c.reason,
    impact: c.impact as ImpactEntry[],
    proposed: (c.proposed as ProposedChange | null) ?? null,
    base_version: c.baseVersion,
    status: c.status as ChangeRequestBody["status"],
    created_by: v.createdBy,
    created_via: c.createdVia as ChangeRequestBody["created_via"],
    decision: v.decision
      ? {
          status: v.decision.status as "approved" | "rejected",
          by: v.decision.by,
          at: iso(v.decision.at),
          comment: v.decision.comment,
        }
      : null,
    resulting_version: v.resultingVersion,
    can_edit: edit && OPEN.has(c.status),
    can_decide: decide && c.status === "submitted",
    created_at: iso(c.createdAt),
    updated_at: iso(c.updatedAt),
  };
}

function toApprovalBody(v: ApprovalView, s: ProjectStanding): ApprovalBody {
  const a = v.approval;
  const withdrawable = !(a.entityType === "change_request" && a.approvalType === "internal");
  return {
    id: a.id,
    project_id: a.projectId,
    entity_type: a.entityType as ApprovalBody["entity_type"],
    entity_id: a.entityId,
    entity_version: a.entityVersion,
    target: v.target,
    approval_type: a.approvalType as ApprovalBody["approval_type"],
    status: a.status as ApprovalBody["status"],
    requested_by: v.requestedBy,
    approver: v.approver,
    decided_at: isoOrNull(a.decidedAt),
    comment: a.comment,
    can_withdraw: a.status === "pending" && withdrawable && can(s.actor, "project.manage", s.resource),
    created_at: iso(a.createdAt),
  };
}

function toPortalApprovalBody(a: PortalApproval): PortalApprovalBody {
  return {
    id: a.id,
    entity_type: a.entityType as PortalApprovalBody["entity_type"],
    entity_version: a.entityVersion,
    status: a.status as PortalApprovalBody["status"],
    created_at: iso(a.createdAt),
    decided_at: isoOrNull(a.decidedAt),
    comment: a.comment,
    requirement: a.requirement
      ? {
          id: a.requirement.id,
          code: a.requirement.code,
          version: a.requirement.version,
          title: a.requirement.title,
          description: a.requirement.description,
          acceptance_criteria: a.requirement.acceptanceCriteria,
          priority: a.requirement.priority as Priority,
        }
      : null,
    change_request: a.changeRequest
      ? {
          ...a.changeRequest,
          proposed: (a.changeRequest.proposed as ProposedChange | null) ?? null,
          status: a.changeRequest.status as ChangeRequestBody["status"],
        }
      : null,
    milestone: a.milestone,
  };
}

/** The caller's standing on a record named by id alone, given its scope; else `404`. */
async function standingOn(
  db: Database,
  principal: Principal,
  scope: { projectId: string } | null,
  notFound: () => HttpError,
): Promise<ProjectStanding> {
  if (!scope) throw notFound();
  let standing: ProjectStanding;
  try {
    standing = await requireProject(db, principal, scope.projectId);
  } catch (err) {
    if (err instanceof HttpError && err.code === "not_found") throw notFound();
    throw err;
  }
  if (!can(standing.actor, "requirement.read", standing.resource)) throw notFound();
  return standing;
}

async function requireChangeRequest(db: Database, principal: Principal, id: string) {
  return standingOn(
    db,
    principal,
    await findChangeRequestScope(db, principal.userId, id),
    changeRequestNotFound,
  );
}

async function requireApproval(db: Database, principal: Principal, id: string) {
  return standingOn(db, principal, await findApprovalScope(db, principal.userId, id), approvalNotFound);
}

async function readChangeRequest(tx: TenantTransaction, s: ProjectStanding, id: string) {
  const view = await getChangeRequestView(tx, id);
  if (!view) throw changeRequestNotFound();
  return toChangeRequestBody(view, s);
}

function notifyRequirement(tx: TenantTransaction, requirementId: string, projectId: string) {
  return notifyProjectChange(tx, {
    type: "requirement.approved",
    entity_type: "requirement",
    entity_id: requirementId,
    project_id: projectId,
    change: "updated",
    occurred_at: new Date().toISOString(),
  });
}

const shareTenant = (principal: Principal, s: ShareStanding) => ({
  orgId: s.orgId,
  userId: principal.userId,
  projectId: s.projectId,
});

/** The share standing of a client that may approve and raise change requests; `403` for a share that may not. */
async function requireApprovalShare(db: Database, principal: Principal, projectId: string) {
  const standing = await requireShare(db, principal, projectId);
  if (!can(standing.actor, "change_request.create", standing.resource)) {
    throw new HttpError("forbidden", PORTAL_REFUSAL);
  }
  return standing;
}

export function registerChangeRequestRoutes(app: FastifyInstance, { db }: ChangeRequestDeps): void {
  registerRoute(app, listChangeRequestsRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId);
    if (!can(standing.actor, "requirement.read", standing.resource)) {
      throw new HttpError("not_found", "Project not found");
    }
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      listChangeRequests(tx, params.projectId, {
        statuses: query.status,
        requirementId: query.requirement_id,
        offset,
        limit: query.limit,
      }),
    );
    return {
      items: items.map((v) => toChangeRequestBody(v, standing)),
      next_cursor: nextCursor(offset, items.length, total),
      total,
    };
  });

  registerRoute(app, createChangeRequestRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(
      db,
      principal,
      params.projectId,
      "change_request.create",
      CREATE_REFUSAL,
    );
    const created = await guarded(() =>
      withTenant(db, tenant(principal, standing.orgId), async (tx) => {
        const cr = await createChangeRequest(tx, {
          organizationId: standing.orgId,
          projectId: params.projectId,
          requirementId: body.requirement_id,
          title: body.title,
          description: body.description,
          reason: body.reason,
          impact: body.impact,
          proposed: body.proposed,
          submit: body.submit,
          // A REST write with an API token is an agent's (OQ-146).
          via: principal.token ? "agent" : "user",
        });
        if (!cr) throw requirementNotFound();
        return readChangeRequest(tx, standing, cr.id);
      }),
    );
    reply.code(201);
    return created;
  });

  registerRoute(app, getChangeRequestRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireChangeRequest(db, principal, params.changeRequestId);
    return withTenant(db, tenant(principal, standing.orgId), (tx) =>
      readChangeRequest(tx, standing, params.changeRequestId),
    );
  });

  registerRoute(app, updateChangeRequestRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireChangeRequest(db, principal, params.changeRequestId);
    if (!can(standing.actor, "change_request.create", standing.resource)) {
      throw new HttpError("forbidden", CREATE_REFUSAL);
    }
    return guarded(() =>
      withTenant(db, tenant(principal, standing.orgId), async (tx) => {
        const updated = await updateChangeRequest(tx, params.changeRequestId, body);
        if (!updated) throw changeRequestNotFound();
        return readChangeRequest(tx, standing, params.changeRequestId);
      }),
    );
  });

  registerRoute(app, submitChangeRequestRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireChangeRequest(db, principal, params.changeRequestId);
    if (!can(standing.actor, "change_request.create", standing.resource)) {
      throw new HttpError("forbidden", CREATE_REFUSAL);
    }
    return guarded(() =>
      withTenant(db, tenant(principal, standing.orgId), async (tx) => {
        if (!(await submitChangeRequest(tx, params.changeRequestId))) throw changeRequestNotFound();
        return readChangeRequest(tx, standing, params.changeRequestId);
      }),
    );
  });

  registerRoute(app, withdrawChangeRequestRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireChangeRequest(db, principal, params.changeRequestId);
    if (!can(standing.actor, "change_request.create", standing.resource)) {
      throw new HttpError("forbidden", CREATE_REFUSAL);
    }
    return guarded(() =>
      withTenant(db, tenant(principal, standing.orgId), async (tx) => {
        if (!(await withdrawChangeRequest(tx, params.changeRequestId))) throw changeRequestNotFound();
        return readChangeRequest(tx, standing, params.changeRequestId);
      }),
    );
  });

  registerRoute(app, decideChangeRequestRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireChangeRequest(db, principal, params.changeRequestId);
    if (!can(standing.actor, "approval.decide", { ...standing.resource, approvalTarget: "change_request" })) {
      throw new HttpError("forbidden", DECIDE_REFUSAL);
    }
    return guarded(() =>
      withTenant(db, tenant(principal, standing.orgId), async (tx) => {
        const decided = await decideChangeRequest(tx, params.changeRequestId, {
          decision: body.decision,
          comment: body.comment,
          userId: principal.userId,
        });
        if (!decided) throw changeRequestNotFound();
        const { changeRequest } = decided;
        if (decided.requirementVersion !== null && changeRequest.requirementId) {
          await notifyRequirement(tx, changeRequest.requirementId, changeRequest.projectId);
        }
        return readChangeRequest(tx, standing, params.changeRequestId);
      }),
    );
  });

  registerRoute(app, listApprovalsRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId);
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      listApprovals(tx, params.projectId, {
        statuses: query.status,
        approvalTypes: query.approval_type,
        entityTypes: query.entity_type,
        entityId: query.entity_id,
        offset,
        limit: query.limit,
      }),
    );
    return {
      items: items.map((v) => toApprovalBody(v, standing)),
      next_cursor: nextCursor(offset, items.length, total),
      total,
    };
  });

  registerRoute(app, requestApprovalRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId, "project.manage", REQUEST_REFUSAL);
    const body201 = await guarded(() =>
      withTenant(db, tenant(principal, standing.orgId), async (tx) => {
        const created = await requestApproval(tx, {
          organizationId: standing.orgId,
          projectId: params.projectId,
          entityType: body.entity_type,
          entityId: body.entity_id,
          approvalType: body.approval_type,
        });
        if (!created) {
          throw new HttpError("not_found", "Nothing to approve with this id in the project", {
            issues: [{ field: "body.entity_id", message: "Not found in this project" }],
          });
        }
        if (body.entity_type === "requirement" && body.approval_type === "internal") {
          await notifyRequirement(tx, body.entity_id, params.projectId);
        }
        const view = await getApprovalView(tx, created.id);
        if (!view) throw approvalNotFound();
        return toApprovalBody(view, standing);
      }),
    );
    reply.code(201);
    return body201;
  });

  registerRoute(app, withdrawApprovalRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireApproval(db, principal, params.approvalId);
    if (!can(standing.actor, "project.manage", standing.resource)) {
      throw new HttpError("forbidden", REQUEST_REFUSAL);
    }
    return guarded(() =>
      withTenant(db, tenant(principal, standing.orgId), async (tx) => {
        const withdrawn = await withdrawApproval(tx, standing.project.id, params.approvalId);
        if (!withdrawn) throw approvalNotFound();
        const view = await getApprovalView(tx, withdrawn.id);
        if (!view) throw approvalNotFound();
        return toApprovalBody(view, standing);
      }),
    );
  });

  // Portal: a client with `approval` reads approved requirements, raises change requests and decides approvals.

  registerRoute(app, listPortalRequirementsRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireShare(db, principal, params.projectId);
    if (!standing.permissions.includes("approval")) throw new HttpError("forbidden", PORTAL_REFUSAL);
    const items = await withShare(db, shareTenant(principal, standing), (tx) =>
      listPortalRequirements(tx, params.projectId),
    );
    return {
      items: items.map((r) => ({
        id: r.id,
        code: r.code,
        version: r.version,
        title: r.title,
        description: r.description,
        acceptance_criteria: r.acceptanceCriteria,
        priority: r.priority as Priority,
        approved_at: isoOrNull(r.approvedAt),
      })),
    };
  });

  registerRoute(app, getPortalApprovalRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireShare(db, principal, params.projectId);
    const approval = await withShare(db, shareTenant(principal, standing), (tx) =>
      getPortalApproval(tx, params.projectId, params.approvalId),
    );
    if (!approval) throw approvalNotFound();
    return toPortalApprovalBody(approval);
  });

  registerRoute(app, decidePortalApprovalRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireShare(db, principal, params.projectId);
    const decided = await guarded(() =>
      withShare(db, shareTenant(principal, standing), async (tx) => {
        const current = await getPortalApproval(tx, params.projectId, params.approvalId);
        if (!current) throw approvalNotFound();
        const target = current.entityType as "requirement" | "change_request" | "deliverable";
        if (!can(standing.actor, "approval.decide", { ...standing.resource, approvalTarget: target })) {
          throw new HttpError("forbidden", PORTAL_REFUSAL);
        }
        const updated = await decideClientApproval(tx, params.projectId, params.approvalId, {
          decision: body.decision,
          comment: body.comment,
          userId: principal.userId,
        });
        if (!updated) throw approvalNotFound();
        return getPortalApproval(tx, params.projectId, params.approvalId);
      }),
    );
    if (!decided) throw approvalNotFound();
    return toPortalApprovalBody(decided);
  });

  registerRoute(app, createPortalChangeRequestRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const standing = await requireApprovalShare(db, principal, params.projectId);
    const created = await guarded(() =>
      withShare(db, shareTenant(principal, standing), async (tx) => {
        const cr = await createChangeRequest(tx, {
          organizationId: standing.projectOrgId,
          projectId: params.projectId,
          requirementId: body.requirement_id,
          title: body.title,
          description: body.description,
          reason: body.reason,
          impact: body.impact,
          proposed: body.proposed,
          submit: true,
          via: "share",
        });
        if (!cr) throw requirementNotFound();
        return cr;
      }),
    );
    reply.code(201);
    return {
      id: created.id,
      code: created.code,
      requirement_id: created.requirementId,
      title: created.title,
      description: created.description,
      reason: created.reason,
      proposed: (created.proposed as ProposedChange | null) ?? null,
      status: created.status as ChangeRequestBody["status"],
      created_at: iso(created.createdAt),
    };
  });
}
