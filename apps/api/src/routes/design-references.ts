// Design references: publish, review, approve, design feedback and implementation progress (T-083, FR-6.3, AC-21;
// OQ-012, OQ-053, OQ-156 – OQ-161). A reference the caller may not read is `404`, whether or not it exists.
// Reading needs `requirement.read`; publishing, editing and asking for a review `design_reference.write`; a decision
// `approval.decide` on a design reference (a designer decides only these, OQ-053); a comment `comment.write`.
// No change notice: SSE has no design change type, the screen refetches after its own writes (OQ-161).
import {
  createDesignCommentRoute,
  createDesignReferenceRoute,
  type DesignReference as DesignReferenceBody,
  type DesignReferenceDetail,
  decideDesignReferenceRoute,
  getDesignReferenceRoute,
  listDesignCommentsRoute,
  listDesignReferencesRoute,
  requestDesignReviewRoute,
  updateDesignReferenceRoute,
} from "@pip/contracts";
import {
  addDesignReferenceComment,
  createDesignReference,
  type Database,
  DesignReferenceLinkError,
  DesignReferenceStateError,
  type DesignReferenceView,
  decideDesignReference,
  findDesignReferenceScope,
  getDesignReferenceView,
  listDesignReferenceApprovals,
  listDesignReferenceComments,
  listDesignReferences,
  requestDesignReview,
  type TenantTransaction,
  updateDesignReference,
  VersionConflictError,
  withTenant,
} from "@pip/db";
import { can } from "@pip/domain";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { decodeCursor, ifMatchVersion, nextCursor } from "../lib/http.js";
import { type ProjectStanding, requireProject } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";

export interface DesignReferenceDeps {
  db: Database;
}

const WRITE_REFUSAL = "Only owners, admins, managers and designers publish and edit design references";
const DECIDE_REFUSAL = "Your project role does not allow approving design references";
const COMMENT_REFUSAL = "Your project role does not allow comments";

const tenant = (principal: Principal, orgId: string) => ({ orgId, userId: principal.userId });
const referenceNotFound = () => new HttpError("not_found", "Design reference not found");
const iso = (d: Date) => d.toISOString();

const STATE_MESSAGES: Record<DesignReferenceStateError["reason"], string> = {
  already_decided: "This design reference was approved or rejected already",
  not_in_review: "Ask for a review before approving or rejecting",
};

function rightsOf(s: ProjectStanding) {
  return {
    edit: can(s.actor, "design_reference.write", s.resource),
    decide: can(s.actor, "approval.decide", { ...s.resource, approvalTarget: "design_reference" }),
    comment: can(s.actor, "comment.write", s.resource),
  };
}

function toBody(view: DesignReferenceView, s: ProjectStanding): DesignReferenceBody {
  const r = view.reference;
  const rights = rightsOf(s);
  return {
    id: r.id,
    project_id: r.projectId,
    title: r.title,
    url: r.url,
    requirement: view.requirement,
    task: view.task
      ? {
          id: view.task.id,
          title: view.task.title,
          status: view.task.status,
          external_id: view.task.externalId,
        }
      : null,
    approval_status: r.approvalStatus as DesignReferenceBody["approval_status"],
    progress: view.progress,
    outstanding: view.outstanding,
    comments: view.comments,
    version: r.version,
    created_by: view.createdBy,
    can_edit: rights.edit,
    can_decide: rights.decide && r.approvalStatus === "pending",
    can_comment: rights.comment,
    created_at: iso(r.createdAt),
    updated_at: iso(r.updatedAt),
  };
}

async function readDetail(
  tx: TenantTransaction,
  s: ProjectStanding,
  id: string,
): Promise<DesignReferenceDetail | null> {
  const view = await getDesignReferenceView(tx, id);
  if (!view) return null;
  const history = await listDesignReferenceApprovals(tx, id);
  return {
    ...toBody(view, s),
    approvals: history.map((a) => ({
      id: a.id,
      status: a.status as DesignReferenceDetail["approvals"][number]["status"],
      requested_by: a.requestedBy,
      approver: a.approver,
      comment: a.comment,
      decided_at: a.decidedAt ? iso(a.decidedAt) : null,
      created_at: iso(a.createdAt),
    })),
  };
}

/** The caller's standing on a design reference they may read; else `404`. */
async function requireReference(db: Database, principal: Principal, id: string) {
  const scope = await findDesignReferenceScope(db, principal.userId, id);
  if (!scope) throw referenceNotFound();
  let standing: ProjectStanding;
  try {
    standing = await requireProject(db, principal, scope.projectId);
  } catch (err) {
    if (err instanceof HttpError && err.code === "not_found") throw referenceNotFound();
    throw err;
  }
  if (!can(standing.actor, "requirement.read", standing.resource)) throw referenceNotFound();
  return standing;
}

function linkError(err: DesignReferenceLinkError): HttpError {
  const what = err.field === "requirement_id" ? "Requirement" : "Task";
  return new HttpError("not_found", `${what} not found in this project`, {
    issues: [{ field: `body.${err.field}`, message: "Not in this project" }],
  });
}

export function registerDesignReferenceRoutes(app: FastifyInstance, { db }: DesignReferenceDeps): void {
  registerRoute(app, listDesignReferencesRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId);
    if (!can(standing.actor, "requirement.read", standing.resource)) {
      throw new HttpError("not_found", "Project not found");
    }
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      listDesignReferences(tx, params.projectId, {
        q: query.q,
        requirementId: query.requirement_id,
        taskId: query.task_id,
        approvalStatuses: query.approval_status,
        outstanding: query.outstanding,
        offset,
        limit: query.limit,
      }),
    );
    return {
      items: items.map((v) => toBody(v, standing)),
      next_cursor: nextCursor(offset, items.length, total),
      total,
    };
  });

  registerRoute(app, createDesignReferenceRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(
      db,
      principal,
      params.projectId,
      "design_reference.write",
      WRITE_REFUSAL,
    );
    try {
      const detail = await withTenant(db, tenant(principal, standing.orgId), async (tx) => {
        const created = await createDesignReference(tx, {
          organizationId: standing.orgId,
          projectId: params.projectId,
          title: body.title,
          url: body.url,
          requirementId: body.requirement_id,
          taskId: body.task_id,
        });
        return readDetail(tx, standing, created.id);
      });
      reply.code(201);
      return detail as DesignReferenceDetail;
    } catch (err) {
      if (err instanceof DesignReferenceLinkError) throw linkError(err);
      throw err;
    }
  });

  registerRoute(app, getDesignReferenceRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireReference(db, principal, params.designReferenceId);
    const detail = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      readDetail(tx, standing, params.designReferenceId),
    );
    if (!detail) throw referenceNotFound();
    return detail;
  });

  registerRoute(app, updateDesignReferenceRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireReference(db, principal, params.designReferenceId);
    if (!rightsOf(standing).edit) throw new HttpError("forbidden", WRITE_REFUSAL);
    const version = ifMatchVersion(req);
    const ctx = tenant(principal, standing.orgId);
    try {
      return await withTenant(db, ctx, async (tx) => {
        const updated = await updateDesignReference(
          tx,
          params.designReferenceId,
          {
            title: body.title,
            url: body.url,
            requirementId: body.requirement_id,
            taskId: body.task_id,
          },
          { expectedVersion: version },
        );
        if (!updated) throw referenceNotFound();
        return (await readDetail(tx, standing, params.designReferenceId)) as DesignReferenceDetail;
      });
    } catch (err) {
      if (err instanceof VersionConflictError) {
        const current = await withTenant(db, ctx, (tx) => readDetail(tx, standing, params.designReferenceId));
        throw new HttpError("version_conflict", "The design reference changed since you read it", {
          current,
        });
      }
      if (err instanceof DesignReferenceLinkError) throw linkError(err);
      throw err;
    }
  });

  registerRoute(app, requestDesignReviewRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireReference(db, principal, params.designReferenceId);
    if (!rightsOf(standing).edit) throw new HttpError("forbidden", WRITE_REFUSAL);
    try {
      return await withTenant(db, tenant(principal, standing.orgId), async (tx) => {
        const requested = await requestDesignReview(tx, params.designReferenceId);
        if (!requested) throw referenceNotFound();
        return (await readDetail(tx, standing, params.designReferenceId)) as DesignReferenceDetail;
      });
    } catch (err) {
      if (err instanceof DesignReferenceStateError) {
        throw new HttpError(err.reason, STATE_MESSAGES[err.reason]);
      }
      throw err;
    }
  });

  registerRoute(app, decideDesignReferenceRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireReference(db, principal, params.designReferenceId);
    if (!rightsOf(standing).decide) throw new HttpError("forbidden", DECIDE_REFUSAL);
    try {
      return await withTenant(db, tenant(principal, standing.orgId), async (tx) => {
        const decided = await decideDesignReference(tx, params.designReferenceId, {
          decision: body.decision,
          comment: body.comment || null,
          userId: principal.userId,
        });
        if (!decided) throw referenceNotFound();
        return (await readDetail(tx, standing, params.designReferenceId)) as DesignReferenceDetail;
      });
    } catch (err) {
      if (err instanceof DesignReferenceStateError) {
        throw new HttpError(err.reason, STATE_MESSAGES[err.reason]);
      }
      throw err;
    }
  });

  registerRoute(app, listDesignCommentsRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireReference(db, principal, params.designReferenceId);
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      listDesignReferenceComments(tx, params.designReferenceId, { offset, limit: query.limit }),
    );
    return {
      items: items.map((c) => ({ id: c.id, author: c.author, body: c.body, created_at: iso(c.createdAt) })),
      next_cursor: nextCursor(offset, items.length, total),
      total,
    };
  });

  registerRoute(app, createDesignCommentRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const standing = await requireReference(db, principal, params.designReferenceId);
    if (!rightsOf(standing).comment) throw new HttpError("forbidden", COMMENT_REFUSAL);
    const comment = await withTenant(db, tenant(principal, standing.orgId), async (tx) => {
      const view = await getDesignReferenceView(tx, params.designReferenceId);
      if (!view) throw referenceNotFound();
      return addDesignReferenceComment(tx, view.reference, principal.userId, body.body);
    });
    reply.code(201);
    return {
      id: comment.id,
      author: comment.author,
      body: comment.body,
      created_at: iso(comment.createdAt),
    };
  });
}
