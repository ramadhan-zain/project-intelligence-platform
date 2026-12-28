// Implementation summary events (T-065, FR-8.7, OQ-149): an `implementation.summary` event, from a hook or the CLI
// through event intake, becomes the task's summary record, the same one MCP and REST write for the same summary.
// Its task is the one the payload's `task_id` names in the event's project, else the task its source knows as
// `task_external_id`; none → `skipped` / `unknown_task`.
import type { ImplementationSummaryPayloadV1 } from "@pip/contracts";
import {
  findSourceTask,
  getTaskView,
  notifyProjectChange,
  type ProjectEvent,
  recordImplementationSummary,
  type Task,
  type TenantTransaction,
} from "@pip/db";
import { isUuid } from "../runtime/index.js";
import type { Outcome } from "./outcome.js";

async function summaryTask(
  tx: TenantTransaction,
  event: ProjectEvent,
  payload: ImplementationSummaryPayloadV1 & { task_id?: unknown },
): Promise<Task | null> {
  const ids = [payload.task_id, payload.task_external_id].filter(
    (v): v is string => typeof v === "string" && isUuid(v),
  );
  for (const id of ids) {
    const view = await getTaskView(tx, id);
    if (view && view.task.projectId === event.projectId) return view.task;
  }
  const external = payload.task_external_id;
  return (
    (event.integrationId ? await findSourceTask(tx, event.projectId, event.integrationId, external) : null) ??
    (await findSourceTask(tx, event.projectId, null, external))
  );
}

export async function processImplementationSummary(
  tx: TenantTransaction,
  event: ProjectEvent,
  payload: ImplementationSummaryPayloadV1,
): Promise<Outcome> {
  const task = await summaryTask(tx, event, payload);
  if (!task) return { result: "skipped", reason: "unknown_task" };
  const { created } = await recordImplementationSummary(tx, {
    organizationId: task.organizationId,
    projectId: task.projectId,
    taskId: task.id,
    repositoryId: event.repositoryId,
    summary: payload.summary,
    changedFiles: payload.changed_files,
    pullRequestNumber: payload.pull_request ?? null,
    commitShas: payload.commits,
    eventId: event.id,
    createdVia: "agent",
  });
  if (created) {
    await notifyProjectChange(tx, {
      type: "task.changed",
      entity_type: "task",
      entity_id: task.id,
      project_id: task.projectId,
      change: "updated",
      occurred_at: event.occurredAt.toISOString(),
    });
  }
  return { result: "applied", reason: null };
}
