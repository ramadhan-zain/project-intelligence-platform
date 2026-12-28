// Implementation summaries (T-065, FR-8.7, OQ-149): reading needs `task.read`, submitting `task.write`. The same
// summary again answers the stored one (`200`); with an API token the submission is an agent's (BR-012). Audited as
// `implementation_summary.submitted` (OQ-030).
import { listImplementationSummariesRoute, submitImplementationSummaryRoute } from "@pip/contracts";
import { type Database, getTaskView, listImplementationSummaries, recordAudit, withTenant } from "@pip/db";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { requireTask } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";
import {
  publishImplementationSummary,
  readImplementationSummary,
  toImplementationSummaryBody,
} from "../services/implementation-summaries.js";

export interface ImplementationSummaryDeps {
  db: Database;
}

const tenant = (principal: Principal, orgId: string) => ({ orgId, userId: principal.userId });
const taskNotFound = () => new HttpError("not_found", "Task not found");

export function registerImplementationSummaryRoutes(app: FastifyInstance, { db }: ImplementationSummaryDeps) {
  registerRoute(app, listImplementationSummariesRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireTask(db, principal, params.taskId);
    return withTenant(db, tenant(principal, orgId), async (tx) => {
      if (!(await getTaskView(tx, params.taskId))) throw taskNotFound();
      const views = await listImplementationSummaries(tx, params.taskId);
      return { items: views.map(toImplementationSummaryBody) };
    });
  });

  registerRoute(app, submitImplementationSummaryRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireTask(
      db,
      principal,
      params.taskId,
      "task.write",
      "Your project role does not allow publishing implementation summaries",
    );
    const via = principal.type === "api_token" ? "agent" : "user";
    const { body: out, created } = await withTenant(db, tenant(principal, orgId), async (tx) => {
      const view = await getTaskView(tx, params.taskId);
      if (!view) throw taskNotFound();
      const { summary, created } = await publishImplementationSummary(
        tx,
        view.task,
        {
          summary: body.summary,
          changedFiles: body.changed_files,
          pullRequest: body.pull_request ?? null,
          commits: body.commits,
        },
        { via, userId: principal.userId },
      );
      await recordAudit(tx, {
        action: "implementation_summary.submitted",
        actorType: via === "agent" ? "agent" : "user",
        actorId: principal.userId,
        targetType: "implementation_summary",
        targetId: summary.id,
        projectId: view.task.projectId,
        after: { task_id: view.task.id, pull_request: body.pull_request ?? null, created },
      });
      return { body: await readImplementationSummary(tx, view.task.id, summary.id), created };
    });
    reply.code(created ? 201 : 200);
    return out;
  });
}
