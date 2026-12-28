// Implementation summaries (T-065, FR-8.7, OQ-149): the write REST and MCP share, and the REST body. The event
// processor writes the same record for an `implementation.summary` event (apps/worker), so one summary is one row
// whichever path it came by.
import type { ImplementationSummary } from "@pip/contracts";
import {
  type ImplementationSummaryVia,
  type ImplementationSummaryView,
  listImplementationSummaries,
  recordImplementationSummary,
  type Task,
  type TenantTransaction,
} from "@pip/db";
import { notifyTaskChanged } from "./tasks.js";

export interface SummaryInput {
  summary: string;
  changedFiles: readonly string[];
  pullRequest?: number | null;
  commits: readonly string[];
}

/** Stores the task's summary unless it already has the same one; a new one is announced as a task change. */
export async function publishImplementationSummary(
  tx: TenantTransaction,
  task: Task,
  input: SummaryInput,
  by: { via: ImplementationSummaryVia; userId: string; eventId?: string | null },
) {
  const result = await recordImplementationSummary(tx, {
    organizationId: task.organizationId,
    projectId: task.projectId,
    taskId: task.id,
    summary: input.summary,
    changedFiles: input.changedFiles,
    pullRequestNumber: input.pullRequest ?? null,
    commitShas: input.commits,
    eventId: by.eventId ?? null,
    createdVia: by.via,
    createdBy: by.userId,
  });
  if (result.created) await notifyTaskChanged(tx, task, "updated");
  return result;
}

export function toImplementationSummaryBody(view: ImplementationSummaryView): ImplementationSummary {
  const { row, pullRequest } = view;
  return {
    id: row.id,
    task_id: row.taskId,
    summary: row.summary,
    changed_files: row.changedFiles,
    pull_request:
      row.pullRequestNumber === null
        ? null
        : {
            number: row.pullRequestNumber,
            id: pullRequest?.id ?? null,
            title: pullRequest?.title ?? null,
            status: pullRequest?.status ?? null,
            url: pullRequest?.url ?? null,
          },
    commits: view.commits,
    agent_generated: row.createdVia === "agent",
    created_at: row.createdAt.toISOString(),
  };
}

/** The summary as REST answers it, resolved like the list. */
export async function readImplementationSummary(
  tx: TenantTransaction,
  taskId: string,
  id: string,
): Promise<ImplementationSummary> {
  const view = (await listImplementationSummaries(tx, taskId)).find((v) => v.row.id === id);
  if (!view) throw new Error(`implementation summary ${id} not found on task ${taskId}`);
  return toImplementationSummaryBody(view);
}
