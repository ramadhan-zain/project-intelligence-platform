// Requirements, versions, diff, approval decisions and task links (T-080, FR-2.3, FR-5.6, FR-5.7, FR-5.11, AC-11,
// AC-12; OQ-152 – OQ-155). A requirement the caller may not read is `404`, whether or not it exists. Creating,
// editing and setting a status need `requirement.create`; a decision needs `approval.decide` on a requirement;
// linking a task needs `task.write`. A content edit and a decision queue `requirement.approved` (the one change type
// requirements have, OQ-082: `change` says what happened).
import {
  createRequirementRoute,
  decideRequirementVersionRoute,
  diffRequirementRoute,
  getRequirementRoute,
  getRequirementVersionRoute,
  linkRequirementTaskRoute,
  listRequirementsRoute,
  listRequirementVersionsRoute,
  listTaskRequirementsRoute,
  parseSort,
  type Requirement as RequirementBody,
  type RequirementDetail,
  type RequirementVersion as RequirementVersionBody,
  unlinkRequirementTaskRoute,
  updateRequirementRoute,
} from "@pip/contracts";
import {
  createRequirement,
  type Database,
  decideRequirementVersion,
  findRequirementScope,
  getRequirementVersion,
  getRequirementView,
  linkRequirementTask,
  listRequirements,
  listRequirementTasks,
  listRequirementVersions,
  listTaskLinkedRequirements,
  notifyProjectChange,
  RequirementCodeTakenError,
  RequirementStateError,
  type RequirementVersionEntry,
  type RequirementView,
  type TenantTransaction,
  unlinkRequirementTask,
  updateRequirement,
  VersionConflictError,
  withTenant,
} from "@pip/db";
import { can } from "@pip/domain";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { diffLines } from "../lib/diff.js";
import { decodeCursor, ifMatchVersion, nextCursor } from "../lib/http.js";
import { type ProjectStanding, requireProject, requireTask } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";

export interface RequirementDeps {
  db: Database;
}

const EDIT_REFUSAL = "Only owners, admins and the project's managers create and edit requirements";
const DECIDE_REFUSAL = "Your project role does not allow approving requirements";
const LINK_REFUSAL = "Your project role does not allow linking tasks";

const tenant = (principal: Principal, orgId: string) => ({ orgId, userId: principal.userId });
const requirementNotFound = () => new HttpError("not_found", "Requirement not found");
const iso = (d: Date) => d.toISOString();

const STATE_MESSAGES: Record<RequirementStateError["reason"], string> = {
  already_decided: "This version was approved or rejected already",
  version_superseded: "A newer version exists: decide on the latest one",
  not_approved: "Approve the latest version before marking the requirement implemented or verified",
  change_request_required:
    "A version of this requirement is approved: raise a change request to change its content (BR-011)",
};

function rightsOf(s: ProjectStanding) {
  return {
    edit: can(s.actor, "requirement.create", s.resource),
    decide: can(s.actor, "approval.decide", { ...s.resource, approvalTarget: "requirement" }),
    link: can(s.actor, "task.write", s.resource),
    propose: can(s.actor, "change_request.create", s.resource),
    requestApproval: can(s.actor, "project.manage", s.resource),
  };
}

function toRequirementBody(view: RequirementView, s: ProjectStanding): RequirementBody {
  const r = view.requirement;
  const rights = rightsOf(s);
  const open = r.approvalStatus === "not_requested" || r.approvalStatus === "pending";
  return {
    id: r.id,
    project_id: r.projectId,
    code: r.code,
    title: r.title,
    description: r.description,
    acceptance_criteria: r.acceptanceCriteria,
    priority: r.priority as RequirementBody["priority"],
    status: r.status as RequirementBody["status"],
    approval_status: r.approvalStatus as RequirementBody["approval_status"],
    version: r.version,
    linked_tasks: view.linkedTasks,
    created_by: view.createdBy,
    can_edit: rights.edit,
    can_decide: rights.decide && open,
    can_link: rights.link,
    change_request_required: view.approvedVersion !== null,
    can_propose_change: rights.propose && view.approvedVersion !== null,
    can_request_approval: rights.requestApproval,
    created_at: iso(r.createdAt),
    updated_at: iso(r.updatedAt),
  };
}

async function readDetail(
  tx: TenantTransaction,
  s: ProjectStanding,
  requirementId: string,
): Promise<RequirementDetail | null> {
  const view = await getRequirementView(tx, requirementId);
  if (!view) return null;
  const tasks = await listRequirementTasks(tx, requirementId);
  return {
    ...toRequirementBody(view, s),
    approved_version: view.approvedVersion,
    tasks: tasks.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      external_id: t.externalId,
      linked_at: iso(t.linkedAt),
    })),
  };
}

function toVersionBody(v: RequirementVersionEntry): RequirementVersionBody {
  return {
    version: v.version,
    title: v.title,
    description: v.description,
    acceptance_criteria: v.acceptanceCriteria,
    priority: v.priority as RequirementVersionBody["priority"],
    status: v.status as RequirementVersionBody["status"],
    approval_status: v.approvalStatus as RequirementVersionBody["approval_status"],
    changed_fields: v.changedFields.map((f) => (f === "acceptanceCriteria" ? "acceptance_criteria" : f)),
    changed_by: v.changedBy,
    approved_by: v.approvedBy,
    approved_at: v.approvedAt ? iso(v.approvedAt) : null,
    created_at: iso(v.createdAt),
  };
}

export function notifyRequirement(
  tx: TenantTransaction,
  r: { id: string; projectId: string },
  change: "created" | "updated" | "deleted",
) {
  return notifyProjectChange(tx, {
    type: "requirement.approved",
    entity_type: "requirement",
    entity_id: r.id,
    project_id: r.projectId,
    change,
    occurred_at: new Date().toISOString(),
  });
}

/** The caller's standing on a requirement they may read; else `404`. */
export async function requireRequirement(db: Database, principal: Principal, requirementId: string) {
  const scope = await findRequirementScope(db, principal.userId, requirementId);
  if (!scope) throw requirementNotFound();
  let standing: ProjectStanding;
  try {
    standing = await requireProject(db, principal, scope.projectId);
  } catch (err) {
    if (err instanceof HttpError && err.code === "not_found") throw requirementNotFound();
    throw err;
  }
  if (!can(standing.actor, "requirement.read", standing.resource)) throw requirementNotFound();
  return standing;
}

function stateError(err: RequirementStateError): HttpError {
  return new HttpError(err.reason, STATE_MESSAGES[err.reason]);
}

export function registerRequirementRoutes(app: FastifyInstance, { db }: RequirementDeps): void {
  registerRoute(app, listRequirementsRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId);
    if (!can(standing.actor, "requirement.read", standing.resource)) {
      throw new HttpError("not_found", "Project not found");
    }
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      listRequirements(tx, params.projectId, {
        q: query.q,
        statuses: query.status,
        approvalStatuses: query.approval_status,
        sort: parseSort(query.sort),
        offset,
        limit: query.limit,
      }),
    );
    return {
      items: items.map((v) => toRequirementBody(v, standing)),
      next_cursor: nextCursor(offset, items.length, total),
      total,
    };
  });

  registerRoute(app, createRequirementRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(
      db,
      principal,
      params.projectId,
      "requirement.create",
      EDIT_REFUSAL,
    );
    try {
      const detail = await withTenant(db, tenant(principal, standing.orgId), async (tx) => {
        const created = await createRequirement(tx, {
          organizationId: standing.orgId,
          projectId: params.projectId,
          code: body.code,
          title: body.title,
          description: body.description,
          acceptanceCriteria: body.acceptance_criteria,
          priority: body.priority,
        });
        await notifyRequirement(tx, created, "created");
        return readDetail(tx, standing, created.id);
      });
      reply.code(201);
      return detail as RequirementDetail;
    } catch (err) {
      if (err instanceof RequirementCodeTakenError) {
        throw new HttpError("code_taken", `Another requirement of the project is ${err.code}`, {
          issues: [{ field: "code", message: "Taken in this project" }],
        });
      }
      throw err;
    }
  });

  registerRoute(app, getRequirementRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireRequirement(db, principal, params.requirementId);
    const detail = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      readDetail(tx, standing, params.requirementId),
    );
    if (!detail) throw requirementNotFound();
    return detail;
  });

  registerRoute(app, updateRequirementRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireRequirement(db, principal, params.requirementId);
    if (!can(standing.actor, "requirement.create", standing.resource)) {
      throw new HttpError("forbidden", EDIT_REFUSAL);
    }
    const version = ifMatchVersion(req);
    const ctx = tenant(principal, standing.orgId);
    try {
      return await withTenant(db, ctx, async (tx) => {
        const before = await getRequirementView(tx, params.requirementId);
        const updated = await updateRequirement(
          tx,
          params.requirementId,
          {
            title: body.title,
            description: body.description,
            acceptanceCriteria: body.acceptance_criteria,
            priority: body.priority,
            status: body.status,
          },
          { expectedVersion: version },
        );
        if (!updated || !before) throw requirementNotFound();
        if (updated.updatedAt.getTime() !== before.requirement.updatedAt.getTime()) {
          await notifyRequirement(tx, updated, "updated");
        }
        return (await readDetail(tx, standing, params.requirementId)) as RequirementDetail;
      });
    } catch (err) {
      if (err instanceof VersionConflictError) {
        const current = await withTenant(db, ctx, (tx) => readDetail(tx, standing, params.requirementId));
        throw new HttpError("version_conflict", "The requirement changed since you read it", { current });
      }
      if (err instanceof RequirementStateError) throw stateError(err);
      throw err;
    }
  });

  registerRoute(app, listRequirementVersionsRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireRequirement(db, principal, params.requirementId);
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      listRequirementVersions(tx, params.requirementId, { offset, limit: query.limit }),
    );
    return { items: items.map(toVersionBody), next_cursor: nextCursor(offset, items.length, total), total };
  });

  registerRoute(app, getRequirementVersionRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireRequirement(db, principal, params.requirementId);
    const version = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      getRequirementVersion(tx, params.requirementId, params.version),
    );
    if (!version) throw new HttpError("not_found", "Version not found");
    return toVersionBody(version);
  });

  registerRoute(app, diffRequirementRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireRequirement(db, principal, params.requirementId);
    const [from, to] = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      Promise.all([
        getRequirementVersion(tx, params.requirementId, query.from),
        getRequirementVersion(tx, params.requirementId, query.to),
      ]),
    );
    if (!from || !to) throw new HttpError("not_found", "Version not found");
    return {
      from: toVersionBody(from),
      to: toVersionBody(to),
      fields: {
        title: diffLines(from.title, to.title),
        description: diffLines(from.description, to.description),
        acceptance_criteria: diffLines(from.acceptanceCriteria, to.acceptanceCriteria),
        priority: diffLines(from.priority ?? "", to.priority ?? ""),
      },
    };
  });

  registerRoute(app, decideRequirementVersionRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireRequirement(db, principal, params.requirementId);
    if (!rightsOf(standing).decide) throw new HttpError("forbidden", DECIDE_REFUSAL);
    try {
      return await withTenant(db, tenant(principal, standing.orgId), async (tx) => {
        const decided = await decideRequirementVersion(tx, params.requirementId, params.version, {
          decision: body.decision,
          comment: body.comment || null,
          userId: principal.userId,
        });
        if (!decided) throw new HttpError("not_found", "Version not found");
        await notifyRequirement(tx, decided, "updated");
        return (await readDetail(tx, standing, params.requirementId)) as RequirementDetail;
      });
    } catch (err) {
      if (err instanceof RequirementStateError) throw stateError(err);
      throw err;
    }
  });

  registerRoute(app, linkRequirementTaskRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireRequirement(db, principal, params.requirementId);
    if (!rightsOf(standing).link) throw new HttpError("forbidden", LINK_REFUSAL);
    return withTenant(db, tenant(principal, standing.orgId), async (tx) => {
      const view = await getRequirementView(tx, params.requirementId);
      if (!view) throw requirementNotFound();
      const linked = await linkRequirementTask(tx, view.requirement, params.taskId);
      if (!linked) throw new HttpError("not_found", "Task not found in this project");
      if (linked.created) await notifyRequirement(tx, view.requirement, "updated");
      return (await readDetail(tx, standing, params.requirementId)) as RequirementDetail;
    });
  });

  registerRoute(app, unlinkRequirementTaskRoute, async ({ params, req, reply }) => {
    const principal = req.principal as Principal;
    const standing = await requireRequirement(db, principal, params.requirementId);
    if (!rightsOf(standing).link) throw new HttpError("forbidden", LINK_REFUSAL);
    await withTenant(db, tenant(principal, standing.orgId), async (tx) => {
      if (!(await unlinkRequirementTask(tx, params.requirementId, params.taskId))) {
        throw new HttpError("not_found", "The task is not linked to this requirement");
      }
      await notifyRequirement(tx, { id: params.requirementId, projectId: standing.project.id }, "updated");
    });
    reply.code(204);
    return null;
  });

  registerRoute(app, listTaskRequirementsRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireTask(db, principal, params.taskId);
    if (!can(standing.actor, "requirement.read", standing.resource)) {
      return { items: [], can_link: false };
    }
    const items = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      listTaskLinkedRequirements(tx, params.taskId),
    );
    return {
      items: items.map((r) => ({
        id: r.id,
        code: r.code,
        title: r.title,
        status: r.status as RequirementBody["status"],
        approval_status: r.approvalStatus as RequirementBody["approval_status"],
        version: r.version,
        linked_at: iso(r.linkedAt),
      })),
      can_link: can(standing.actor, "task.write", standing.resource),
    };
  });
}
