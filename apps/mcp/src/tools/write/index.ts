// The MCP write tools (T-064, FR-8.2, FR-8.3, FR-8.5, BR-012, AC-16, AC-17, OQ-050, OQ-146). Each needs a `write`
// token and the user's own project permission, refuses a field the record's source owns (FR-8.3) with the reason,
// writes as an agent (agent-generated until a person accepts it) and is audited with actor type `agent`, all in one
// tenant transaction. `create_change_request` stores a draft change request (T-081, OQ-176): agent-generated until
// a person submits it.
import { randomUUID } from "node:crypto";
import { HttpError } from "@pip/api/errors";
import { type Caller, requireProject, requireTask } from "@pip/api/membership";
import { publishImplementationSummary } from "@pip/api/services/implementation-summaries";
import { agentMark, assertNotSourceOwned, notifyTaskChanged } from "@pip/api/services/tasks";
import {
  ImplementationSummaryPayloadV1,
  type MCP_WRITE_TOOLS,
  type McpWriteTool,
  ProgressPublishedPayloadV1,
} from "@pip/contracts";
import {
  addTaskComment,
  ChangeRequestStateError,
  createChangeRequest,
  createDocument,
  type Database,
  findRequirementScope,
  getTaskView,
  markEventsEnqueued,
  type NewProjectEvent,
  notifyProjectChange,
  recordAudit,
  recordEvents,
  recordSyncResult,
  type Task,
  type TenantTransaction,
  updateTask,
  withTenant,
} from "@pip/db";
import { can } from "@pip/domain";
import type { z } from "zod";

/** A refusal the server turns into a tool error; mirrors `ToolError` in `server.ts`. */
export class WriteToolError extends Error {
  constructor(
    readonly code: "forbidden" | "not_found" | "source_owned" | "unavailable" | "invalid_arguments",
    message: string,
  ) {
    super(message);
  }
}

type Args<T extends McpWriteTool> = z.output<(typeof MCP_WRITE_TOOLS)[T]["input"]>;

export interface WriteGrant {
  organizationId: string;
  userId: string;
  scopes: readonly string[];
}

const NOTE_TITLE_MAX = 120;
/** What a note's document is titled: its first line, without Markdown heading marks. */
export function noteTitle(text: string): string {
  const first = text.split("\n").find((l) => l.trim() !== "") ?? "Note";
  const plain = first.replace(/^#+\s*/, "").trim() || "Note";
  return plain.length > NOTE_TITLE_MAX ? `${plain.slice(0, NOTE_TITLE_MAX - 1)}…` : plain;
}

/** The write tools of one request, bound to its caller. */
export function writeTools(db: Database, caller: Caller, grant: WriteGrant) {
  const tenant = (orgId: string) => ({ orgId, userId: grant.userId });

  function assertWriteScope() {
    if (!grant.scopes.includes("write")) {
      throw new WriteToolError("forbidden", "This tool needs an API token with the write scope");
    }
  }

  /** The task's standing for `action`; a task the caller may not read is not found. */
  async function taskStanding(taskId: string, action: "task.write" | "comment.write") {
    assertWriteScope();
    return requireTask(db, caller, taskId, action, "Your project role does not allow this change");
  }

  /** A task of the project, or not found. */
  async function taskInProject(tx: TenantTransaction, taskId: string, projectId: string): Promise<Task> {
    const view = await getTaskView(tx, taskId);
    if (!view || view.task.projectId !== projectId) throw new WriteToolError("not_found", "Task not found");
    return view.task;
  }

  /** Stores an agent event of the project (sources: `agent` / `mcp`). */
  async function agentEvent(
    tx: TenantTransaction,
    task: Task | null,
    projectId: string,
    eventType: "progress.published" | "implementation.summary",
    payload: Record<string, unknown>,
  ) {
    const event: NewProjectEvent = {
      organizationId: grant.organizationId,
      projectId,
      repositoryId: null,
      integrationId: null,
      eventType,
      schemaVersion: 1,
      sourceType: "agent",
      sourceName: "mcp",
      adapterVersion: null,
      entityType: task ? "task" : "note",
      entityExternalId: task ? (task.externalId ?? task.id) : randomUUID(),
      externalEventId: randomUUID(),
      occurredAt: new Date(),
      sequence: null,
      payload,
      rawText: JSON.stringify(payload),
    };
    const { stored } = await recordEvents(tx, [event]);
    const row = stored[0];
    if (!row) throw new Error("agent event not stored");
    return row;
  }

  return {
    update_task_status: async (a: Args<"update_task_status">) => {
      const { orgId } = await taskStanding(a.task_id, "task.write");
      return withTenant(db, tenant(orgId), async (tx) => {
        const view = await getTaskView(tx, a.task_id);
        if (!view) throw new WriteToolError("not_found", "Task not found");
        assertNotSourceOwned(view, { status: a.status });
        const before = view.task.status;
        const updated =
          (await updateTask(tx, a.task_id, { status: a.status }, { via: "agent" })) ?? view.task;
        const comment = a.note ? await addTaskComment(tx, view.task, grant.userId, a.note, "agent") : null;
        const changed = updated.version !== view.task.version;
        if (changed || comment) {
          await notifyTaskChanged(tx, updated, "updated");
          await recordAudit(tx, {
            action: "task.status_updated",
            actorType: "agent",
            actorId: grant.userId,
            targetType: "task",
            targetId: a.task_id,
            projectId: updated.projectId,
            before: { status: before },
            after: { status: updated.status, ...(comment ? { comment_id: comment.id } : {}) },
          });
        }
        return {
          task: {
            id: updated.id,
            status: updated.status,
            version: updated.version,
            agent: agentMark(updated.agentChangedAt, updated.acceptedAt, updated.acceptedBy),
          },
          changed,
          comment_id: comment?.id ?? null,
        };
      });
    },

    add_project_note: async (a: Args<"add_project_note">) => {
      assertWriteScope();
      if (a.task_id) {
        const standing = await taskStanding(a.task_id, "comment.write");
        if (standing.project.id !== a.project_id) throw new WriteToolError("not_found", "Task not found");
        return withTenant(db, tenant(standing.orgId), async (tx) => {
          const task = await taskInProject(tx, a.task_id as string, a.project_id);
          const comment = await addTaskComment(tx, task, grant.userId, a.text, "agent");
          await notifyTaskChanged(tx, task, "updated");
          await recordAudit(tx, {
            action: "task_comment.created",
            actorType: "agent",
            actorId: grant.userId,
            targetType: "task_comment",
            targetId: comment.id,
            projectId: task.projectId,
            after: { task_id: task.id },
          });
          return { note: { type: "task_comment", id: comment.id, task_id: task.id } };
        });
      }
      const standing = await requireProject(
        db,
        caller,
        a.project_id,
        "document.write",
        "Your project role does not allow adding documents",
      );
      return withTenant(db, tenant(standing.orgId), async (tx) => {
        const doc = await createDocument(tx, {
          organizationId: standing.orgId,
          projectId: a.project_id,
          title: noteTitle(a.text),
          type: "development_notes",
          format: "markdown",
          content: a.text,
          origin: "agent",
        });
        await notifyProjectChange(tx, {
          type: "document.published",
          entity_type: "document",
          entity_id: doc.id,
          project_id: doc.projectId,
          change: "created",
          occurred_at: new Date().toISOString(),
        });
        await recordAudit(tx, {
          action: "document.created",
          actorType: "agent",
          actorId: grant.userId,
          targetType: "document",
          targetId: doc.id,
          projectId: doc.projectId,
          after: { title: doc.title, type: doc.type },
        });
        return { note: { type: "document", id: doc.id, title: doc.title } };
      });
    },

    publish_progress: async (a: Args<"publish_progress">) => {
      assertWriteScope();
      const standing = await requireProject(
        db,
        caller,
        a.project_id,
        "task.write",
        "Your project role does not allow publishing progress",
      );
      return withTenant(db, tenant(standing.orgId), async (tx) => {
        const task = a.task_id ? await taskInProject(tx, a.task_id, a.project_id) : null;
        const payload = ProgressPublishedPayloadV1.parse({
          ...(task ? { task_external_id: task.externalId ?? task.id, task_id: task.id } : {}),
          summary: a.summary,
          ...(a.status ? { status: a.status } : {}),
        });
        const event = await agentEvent(tx, task, a.project_id, "progress.published", payload);
        // The event is the record: nothing is left for the worker to apply (OQ-146).
        await markEventsEnqueued(tx, [event.id]);
        await recordSyncResult(tx, event, "applied", null);
        await recordAudit(tx, {
          action: "progress.published",
          actorType: "agent",
          actorId: grant.userId,
          targetType: "project_event",
          targetId: event.id,
          projectId: a.project_id,
          after: { task_id: task?.id ?? null, status: a.status ?? null },
        });
        return {
          event: { id: event.id, type: event.eventType, occurred_at: event.occurredAt.toISOString() },
        };
      });
    },

    create_change_request: async (a: Args<"create_change_request">) => {
      assertWriteScope();
      const scope = await findRequirementScope(db, grant.userId, a.requirement_id);
      if (!scope || scope.orgId !== grant.organizationId) {
        throw new WriteToolError("not_found", "Requirement not found");
      }
      const standing = await requireProject(
        db,
        caller,
        scope.projectId,
        "change_request.create",
        "Your project role does not allow raising change requests",
      );
      if (!can(standing.actor, "requirement.read", standing.resource)) {
        throw new WriteToolError("not_found", "Requirement not found");
      }
      return withTenant(db, tenant(standing.orgId), async (tx) => {
        try {
          const cr = await createChangeRequest(tx, {
            organizationId: standing.orgId,
            projectId: scope.projectId,
            requirementId: a.requirement_id,
            title: a.title ?? noteTitle(a.description),
            description: a.description,
            reason: a.reason,
            impact: a.impact,
            proposed: a.proposed ?? null,
            submit: false,
            via: "agent",
          });
          if (!cr) throw new WriteToolError("not_found", "Requirement not found");
          return {
            change_request: {
              id: cr.id,
              code: cr.code,
              status: cr.status,
              requirement_id: cr.requirementId,
              base_version: cr.baseVersion,
            },
          };
        } catch (err) {
          if (err instanceof ChangeRequestStateError) {
            throw new WriteToolError(
              "invalid_arguments",
              "The requirement has no approved version: change its draft directly instead",
            );
          }
          throw err;
        }
      });
    },

    submit_implementation_summary: async (a: Args<"submit_implementation_summary">) => {
      const { orgId } = await taskStanding(a.task_id, "task.write");
      return withTenant(db, tenant(orgId), async (tx) => {
        const view = await getTaskView(tx, a.task_id);
        if (!view) throw new WriteToolError("not_found", "Task not found");
        const task = view.task;
        const payload = ImplementationSummaryPayloadV1.parse({
          task_external_id: task.externalId ?? task.id,
          task_id: task.id,
          summary: a.summary,
          changed_files: a.changed_files,
          ...(a.pull_request ? { pull_request: a.pull_request } : {}),
          commits: a.commits ?? [],
        });
        // The event keeps it on the activity timeline; the summary record is written here, the same one REST and
        // the event processor write for the same summary (T-065, OQ-149), so nothing is left for the worker.
        const event = await agentEvent(tx, task, task.projectId, "implementation.summary", payload);
        await markEventsEnqueued(tx, [event.id]);
        await recordSyncResult(tx, event, "applied", null);
        const { summary, created } = await publishImplementationSummary(
          tx,
          task,
          {
            summary: payload.summary,
            changedFiles: payload.changed_files,
            pullRequest: payload.pull_request ?? null,
            commits: payload.commits,
          },
          { via: "agent", userId: grant.userId, eventId: event.id },
        );
        await recordAudit(tx, {
          action: "implementation_summary.submitted",
          actorType: "agent",
          actorId: grant.userId,
          targetType: "project_event",
          targetId: event.id,
          projectId: task.projectId,
          after: {
            task_id: task.id,
            pull_request: a.pull_request ?? null,
            implementation_summary_id: summary.id,
            created,
          },
        });
        return {
          event: { id: event.id, type: event.eventType, occurred_at: event.occurredAt.toISOString() },
          implementation_summary: { id: summary.id, created },
        };
      });
    },
  } satisfies { [T in McpWriteTool]: (args: Args<T>) => Promise<unknown> };
}

/** What a write refusal from the API's own checks becomes. */
export function writeRefusal(err: unknown): WriteToolError | null {
  if (err instanceof WriteToolError) return err;
  if (err instanceof HttpError && err.code === "source_owned") {
    return new WriteToolError("source_owned", err.message);
  }
  return null;
}
