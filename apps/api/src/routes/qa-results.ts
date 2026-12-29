// QA results, the QA queue, bugs filed from failed results and regressions (T-084, FR-6.4, FR-2.8, AC-22; OQ-013,
// OQ-162 – OQ-165). A result the caller may not read is `404`, whether or not it exists. Reading needs
// `requirement.read`; recording, editing and filing a bug `qa_result.write`. Completing a result or filing its bug
// sends `qa.completed`; filing a bug also `task.changed` for the new bug.
import {
  createQaResultRoute,
  fileQaBugRoute,
  getQaResultRoute,
  listQaQueueRoute,
  listQaResultsRoute,
  type QaOutcome,
  type QaResult as QaResultBody,
  updateQaResultRoute,
} from "@pip/contracts";
import {
  createQaResult,
  type Database,
  fileQaBug,
  findQaResultScope,
  getQaResultView,
  listQaQueue,
  listQaResults,
  notifyProjectChange,
  QaResultLinkError,
  QaResultStateError,
  type QaResultView,
  type TenantTransaction,
  updateQaResult,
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
import { notifyTaskChanged } from "../services/tasks.js";

export interface QaResultDeps {
  db: Database;
}

const WRITE_REFUSAL = "Only owners, admins, managers and QA record test results";

const tenant = (principal: Principal, orgId: string) => ({ orgId, userId: principal.userId });
const resultNotFound = () => new HttpError("not_found", "QA result not found");
const iso = (d: Date) => d.toISOString();

const STATE_MESSAGES: Record<QaResultStateError["reason"], string> = {
  already_completed: "This test is completed: record a new result to test again",
  not_failed: "Only a failed result can have a bug filed",
  bug_filed: "A bug was filed from this result already",
};

const canWrite = (s: ProjectStanding) => can(s.actor, "qa_result.write", s.resource);

function toBody(view: QaResultView, s: ProjectStanding): QaResultBody {
  const r = view.result;
  const write = canWrite(s);
  return {
    id: r.id,
    project_id: r.projectId,
    title: r.title,
    test_status: r.testStatus as QaResultBody["test_status"],
    result: r.result as QaResultBody["result"],
    notes: r.notes,
    task: view.task
      ? {
          id: view.task.id,
          title: view.task.title,
          status: view.task.status,
          external_id: view.task.externalId,
          type: view.task.type,
        }
      : null,
    requirement: view.requirement,
    bug: view.bug,
    regression: view.regression,
    tester: view.tester,
    tested_at: r.testedAt ? iso(r.testedAt) : null,
    version: r.version,
    can_edit: write && r.testStatus !== "completed",
    can_file_bug: write && r.result === "failed" && r.bugTaskId === null,
    created_at: iso(r.createdAt),
    updated_at: iso(r.updatedAt),
  };
}

async function readBody(tx: TenantTransaction, s: ProjectStanding, id: string): Promise<QaResultBody | null> {
  const view = await getQaResultView(tx, id);
  return view ? toBody(view, s) : null;
}

function notifyQa(
  tx: TenantTransaction,
  result: { id: string; projectId: string },
  change: "created" | "updated",
) {
  return notifyProjectChange(tx, {
    type: "qa.completed",
    entity_type: "qa_result",
    entity_id: result.id,
    project_id: result.projectId,
    change,
    occurred_at: new Date().toISOString(),
  });
}

/** The caller's standing on the project of a result they may read; else `404`. */
async function requireResult(db: Database, principal: Principal, id: string) {
  const scope = await findQaResultScope(db, principal.userId, id);
  if (!scope) throw resultNotFound();
  let standing: ProjectStanding;
  try {
    standing = await requireProject(db, principal, scope.projectId);
  } catch (err) {
    if (err instanceof HttpError && err.code === "not_found") throw resultNotFound();
    throw err;
  }
  if (!can(standing.actor, "requirement.read", standing.resource)) throw resultNotFound();
  return standing;
}

/** The caller's standing on a project whose QA they may read; else `404`. */
async function requireProjectQa(db: Database, principal: Principal, projectId: string) {
  const standing = await requireProject(db, principal, projectId);
  if (!can(standing.actor, "requirement.read", standing.resource)) {
    throw new HttpError("not_found", "Project not found");
  }
  return standing;
}

function linkError(err: QaResultLinkError): HttpError {
  const what = err.field === "requirement_id" ? "Requirement" : "Task";
  return new HttpError("not_found", `${what} not found in this project`, {
    issues: [{ field: `body.${err.field}`, message: "Not in this project" }],
  });
}

function stateError(err: QaResultStateError): HttpError {
  return new HttpError(err.reason, STATE_MESSAGES[err.reason]);
}

export function registerQaResultRoutes(app: FastifyInstance, { db }: QaResultDeps): void {
  registerRoute(app, listQaQueueRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireProjectQa(db, principal, params.projectId);
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      listQaQueue(tx, params.projectId, { offset, limit: query.limit }),
    );
    return {
      items: items.map((i) => ({
        task: {
          id: i.task.id,
          title: i.task.title,
          status: i.task.status,
          external_id: i.task.externalId,
          type: i.task.type,
        },
        requirements: i.requirements.map((r) => ({
          id: r.id,
          code: r.code,
          title: r.title,
          acceptance_criteria: r.acceptanceCriteria,
          criteria_version: r.criteriaVersion,
          criteria_approved: r.criteriaApproved,
        })),
        pull_requests: i.pullRequests,
        latest_result: i.latestResult
          ? {
              id: i.latestResult.id,
              result: i.latestResult.result as QaOutcome,
              tested_at: iso(i.latestResult.testedAt),
              regression: i.latestResult.regression,
            }
          : null,
        open_bugs: i.openBugs,
      })),
      next_cursor: nextCursor(offset, items.length, total),
      total,
    };
  });

  registerRoute(app, listQaResultsRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireProjectQa(db, principal, params.projectId);
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      listQaResults(tx, params.projectId, {
        taskId: query.task_id,
        requirementId: query.requirement_id,
        bugTaskId: query.bug_task_id,
        results: query.result,
        regression: query.regression,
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

  registerRoute(app, createQaResultRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId, "qa_result.write", WRITE_REFUSAL);
    try {
      const created = await withTenant(db, tenant(principal, standing.orgId), async (tx) => {
        const row = await createQaResult(tx, {
          organizationId: standing.orgId,
          projectId: params.projectId,
          title: body.title,
          taskId: body.task_id,
          requirementId: body.requirement_id,
          testStatus: body.test_status,
          result: body.result,
          notes: body.notes,
        });
        if (row.testStatus === "completed") await notifyQa(tx, row, "created");
        return readBody(tx, standing, row.id);
      });
      reply.code(201);
      return created as QaResultBody;
    } catch (err) {
      if (err instanceof QaResultLinkError) throw linkError(err);
      throw err;
    }
  });

  registerRoute(app, getQaResultRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireResult(db, principal, params.qaResultId);
    const body = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      readBody(tx, standing, params.qaResultId),
    );
    if (!body) throw resultNotFound();
    return body;
  });

  registerRoute(app, updateQaResultRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireResult(db, principal, params.qaResultId);
    if (!canWrite(standing)) throw new HttpError("forbidden", WRITE_REFUSAL);
    const version = ifMatchVersion(req);
    const ctx = tenant(principal, standing.orgId);
    try {
      return await withTenant(db, ctx, async (tx) => {
        const updated = await updateQaResult(
          tx,
          params.qaResultId,
          { title: body.title, notes: body.notes, testStatus: body.test_status, result: body.result },
          { expectedVersion: version },
        );
        if (!updated) throw resultNotFound();
        if (updated.testStatus === "completed") await notifyQa(tx, updated, "updated");
        return (await readBody(tx, standing, params.qaResultId)) as QaResultBody;
      });
    } catch (err) {
      if (err instanceof VersionConflictError) {
        const current = await withTenant(db, ctx, (tx) => readBody(tx, standing, params.qaResultId));
        throw new HttpError("version_conflict", "The QA result changed since you read it", { current });
      }
      if (err instanceof QaResultStateError) throw stateError(err);
      throw err;
    }
  });

  registerRoute(app, fileQaBugRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const standing = await requireResult(db, principal, params.qaResultId);
    if (!canWrite(standing)) throw new HttpError("forbidden", WRITE_REFUSAL);
    try {
      const filed = await withTenant(db, tenant(principal, standing.orgId), async (tx) => {
        const done = await fileQaBug(tx, params.qaResultId, {
          title: body.title,
          description: body.description,
        });
        if (!done) throw resultNotFound();
        await notifyTaskChanged(tx, done.bug, "created");
        await notifyQa(tx, done.result, "updated");
        return readBody(tx, standing, params.qaResultId);
      });
      reply.code(201);
      return filed as QaResultBody;
    } catch (err) {
      if (err instanceof QaResultStateError) throw stateError(err);
      throw err;
    }
  });
}
