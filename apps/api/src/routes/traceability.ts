// The traceability chain of a requirement (T-085, FR-5.10; OQ-184 – OQ-187): what is linked at each step and its
// state from `traceChain` (@pip/domain), so a missing link is a gap rather than left out. Reading needs
// `requirement.read`, as the requirement does; a requirement the caller may not read is `404`. Linking a
// specification document needs `document.write` and a document of type `specification` of the same project the
// caller reads (OQ-185); a link is sent as `requirement.approved` with `change: updated`, as a task link is.
import {
  getRequirementTraceRoute,
  linkRequirementSpecificationRoute,
  type RequirementTrace,
  type TraceQaResult,
  unlinkRequirementSpecificationRoute,
} from "@pip/contracts";
import {
  type Database,
  getDocumentView,
  getRequirementView,
  linkDocument,
  listApprovals,
  listDesignReferences,
  listLinkedDocuments,
  listQaResults,
  listRequirementTasks,
  type QaResultView,
  type TenantTransaction,
  unlinkDocument,
  withTenant,
} from "@pip/db";
import { can, traceChain } from "@pip/domain";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import type { ProjectStanding } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";
import { reachOf, readable } from "./documents.js";
import { notifyRequirement, requireRequirement } from "./requirements.js";
import { readTaskGit } from "./task-links.js";

export interface TraceabilityDeps {
  db: Database;
}

const LINK_REFUSAL = "Your project role does not allow writing documents";
/** Enough for one requirement's links; the chain is read whole, not paged. */
const MAX = 200;

const tenant = (principal: Principal, orgId: string) => ({ orgId, userId: principal.userId });
const requirementNotFound = () => new HttpError("not_found", "Requirement not found");
const iso = (d: Date) => d.toISOString();
const isoOrNull = (d: Date | null) => (d ? d.toISOString() : null);
const entityOf = (requirementId: string) => ({ type: "requirement", id: requirementId });

function toQaBody(v: QaResultView): TraceQaResult {
  const q = v.result;
  return {
    id: q.id,
    title: q.title,
    task_id: q.taskId,
    test_status: q.testStatus as TraceQaResult["test_status"],
    result: q.result as TraceQaResult["result"],
    tested_at: isoOrNull(q.testedAt),
    regression: v.regression,
  };
}

/** The QA results of the requirement and of its tasks, once each, latest test first (planned ones by creation). */
async function traceQa(tx: TenantTransaction, projectId: string, requirementId: string, taskIds: string[]) {
  const lists = await Promise.all([
    listQaResults(tx, projectId, { requirementId, limit: MAX }),
    ...taskIds.map((taskId) => listQaResults(tx, projectId, { taskId, limit: MAX })),
  ]);
  const byId = new Map<string, QaResultView>();
  for (const v of lists.flatMap((l) => l.items)) byId.set(v.result.id, v);
  const at = (v: QaResultView) => (v.result.testedAt ?? v.result.createdAt).getTime();
  return [...byId.values()].sort((a, b) => at(b) - at(a) || a.result.id.localeCompare(b.result.id));
}

async function readTrace(
  tx: TenantTransaction,
  s: ProjectStanding,
  requirementId: string,
): Promise<RequirementTrace | null> {
  const view = await getRequirementView(tx, requirementId);
  if (!view) return null;
  const r = view.requirement;
  const [specifications, designs, tasks, approvals] = await Promise.all([
    listLinkedDocuments(tx, entityOf(r.id), reachOf(s), ["specification"]),
    listDesignReferences(tx, r.projectId, { requirementId: r.id, limit: MAX }),
    listRequirementTasks(tx, r.id),
    listApprovals(tx, r.projectId, {
      entityTypes: ["requirement"],
      entityId: r.id,
      approvalTypes: ["client"],
      limit: MAX,
    }),
  ]);
  const [gits, qa] = await Promise.all([
    Promise.all(tasks.map((t) => readTaskGit(tx, t))),
    traceQa(
      tx,
      r.projectId,
      r.id,
      tasks.map((t) => t.id),
    ),
  ]);
  const judgedVersion = view.approvedVersion ?? r.version;
  const chain = traceChain({
    specifications: specifications.length,
    designReferences: designs.items.map((d) => ({ approvalStatus: d.reference.approvalStatus })),
    tasks: tasks.map((t, i) => ({
      id: t.id,
      status: t.status,
      hasGitLinks: (gits[i]?.links.length ?? 0) > 0,
      stage: gits[i]?.delivery.stage ?? "none",
    })),
    qaResults: qa.map((v) => ({
      taskId: v.result.taskId,
      title: v.result.title,
      result: v.result.result,
      testedAt: isoOrNull(v.result.testedAt),
    })),
    clientApprovals: approvals.items.map((a) => ({
      version: a.approval.entityVersion,
      status: a.approval.status,
      createdAt: iso(a.approval.createdAt),
    })),
    judgedVersion,
  });
  return {
    requirement: {
      id: r.id,
      code: r.code,
      title: r.title,
      status: r.status as RequirementTrace["requirement"]["status"],
      version: r.version,
      approved_version: view.approvedVersion,
    },
    judged_version: judgedVersion,
    steps: chain.steps,
    specifications: specifications.map((d) => ({
      id: d.id,
      title: d.title,
      visibility: d.visibility as RequirementTrace["specifications"][number]["visibility"],
      linked_at: iso(d.linkedAt),
    })),
    design_references: designs.items.map((d) => ({
      id: d.reference.id,
      title: d.reference.title,
      url: d.reference.url,
      approval_status: d.reference
        .approvalStatus as RequirementTrace["design_references"][number]["approval_status"],
    })),
    tasks: tasks.map((t, i) => {
      const steps = chain.tasks[i];
      return {
        id: t.id,
        title: t.title,
        status: t.status,
        external_id: t.externalId,
        counted: steps?.counted ?? true,
        code: steps?.code ?? "gap",
        merged: steps?.merged ?? "gap",
        qa: steps?.qa ?? "gap",
        git: gits[i] as RequirementTrace["tasks"][number]["git"],
      };
    }),
    qa_results: qa.map(toQaBody),
    client_approvals: approvals.items.map((a) => ({
      id: a.approval.id,
      version: a.approval.entityVersion,
      status: a.approval.status as RequirementTrace["client_approvals"][number]["status"],
      approver: a.approver,
      decided_at: isoOrNull(a.approval.decidedAt),
      comment: a.approval.comment,
      created_at: iso(a.approval.createdAt),
    })),
    can_link_specification: can(s.actor, "document.write", s.resource),
  };
}

export function registerTraceabilityRoutes(app: FastifyInstance, { db }: TraceabilityDeps): void {
  registerRoute(app, getRequirementTraceRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireRequirement(db, principal, params.requirementId);
    const trace = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      readTrace(tx, standing, params.requirementId),
    );
    if (!trace) throw requirementNotFound();
    return trace;
  });

  registerRoute(app, linkRequirementSpecificationRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireRequirement(db, principal, params.requirementId);
    if (!can(standing.actor, "document.write", standing.resource)) {
      throw new HttpError("forbidden", LINK_REFUSAL);
    }
    return withTenant(db, tenant(principal, standing.orgId), async (tx) => {
      const view = await getRequirementView(tx, params.requirementId);
      if (!view) throw requirementNotFound();
      const doc = await getDocumentView(tx, params.documentId);
      if (
        !doc ||
        doc.document.projectId !== view.requirement.projectId ||
        !readable(standing, doc.document.visibility, doc.document.createdBy)
      ) {
        throw new HttpError("not_found", "Document not found in this project");
      }
      if (doc.document.type !== "specification") {
        throw new HttpError("validation_failed", "Only a specification document is linked to a requirement", {
          issues: [{ field: "documentId", message: "Not a specification" }],
        });
      }
      const linked = await linkDocument(tx, doc.document, entityOf(view.requirement.id));
      if (linked.created) await notifyRequirement(tx, view.requirement, "updated");
      return (await readTrace(tx, standing, params.requirementId)) as RequirementTrace;
    });
  });

  registerRoute(app, unlinkRequirementSpecificationRoute, async ({ params, req, reply }) => {
    const principal = req.principal as Principal;
    const standing = await requireRequirement(db, principal, params.requirementId);
    if (!can(standing.actor, "document.write", standing.resource)) {
      throw new HttpError("forbidden", LINK_REFUSAL);
    }
    await withTenant(db, tenant(principal, standing.orgId), async (tx) => {
      if (!(await unlinkDocument(tx, params.documentId, entityOf(params.requirementId)))) {
        throw new HttpError("not_found", "The document is not linked to this requirement");
      }
      await notifyRequirement(tx, { id: params.requirementId, projectId: standing.project.id }, "updated");
    });
    reply.code(204);
    return null;
  });
}
