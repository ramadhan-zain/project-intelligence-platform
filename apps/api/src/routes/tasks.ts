// Tasks, history, comments and dependencies (T-034, FR-5.1 – FR-5.5, FR-8.3, OQ-091 – OQ-095). Reading needs
// `task.read`; changing a task or its dependencies `task.write`; commenting `comment.write`. A change to a field
// the task's source owns answers `422 source_owned`. Every write queues `task.changed` in its transaction.
import {
  acceptTaskCommentRoute,
  acceptTaskRoute,
  addTaskDependencyRoute,
  countTasksRoute,
  createTaskCommentRoute,
  createTaskRoute,
  getTaskRoute,
  listTaskCommentsRoute,
  listTaskHistoryRoute,
  listTasksRoute,
  parseSort,
  removeTaskDependencyRoute,
  type TaskDetail,
  updateTaskRoute,
} from "@pip/contracts";
import {
  acceptTaskAgentChange,
  acceptTaskComment,
  addTaskComment,
  addTaskDependency,
  countTasks,
  createTask,
  type Database,
  DependencyCycleError,
  DependencyExistsError,
  DependencyTaskNotFoundError,
  findCommentTask,
  getTaskView,
  listTaskComments,
  listTasks,
  listTaskVersions,
  recordAudit,
  removeTaskDependency,
  type TaskCountGroup,
  type TaskPatch,
  updateTask,
  VersionConflictError,
  withTenant,
} from "@pip/db";
import { can } from "@pip/domain";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { decodeCursor, ifMatchVersion, nextCursor } from "../lib/http.js";
import { type ProjectStanding, requireProject, requireTask } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";
import {
  assertAssignable,
  assertDatesInOrder,
  assertMilestone,
  assertNotSourceOwned,
  assertPerson,
  notifyTaskChanged,
  readTaskDetail,
  toCommentBody,
  toTaskBody,
  toVersionBody,
} from "../services/tasks.js";

export interface TaskDeps {
  db: Database;
}

const WRITE_REFUSAL = "Your project role does not allow changing tasks";
const tenant = (principal: Principal, orgId: string) => ({ orgId, userId: principal.userId });
const canWrite = (s: ProjectStanding) => can(s.actor, "task.write", s.resource);
const taskNotFound = () => new HttpError("not_found", "Task not found");
/** A write with an API token is an agent's: marked agent-generated until a person accepts it (OQ-050). */
const viaOf = (principal: Principal) => (principal.type === "api_token" ? "agent" : "user");

/** `assignee=me|none|<id>` → user ids and the unassigned flag. */
function assigneeFilter(values: readonly string[] | undefined, principal: Principal) {
  if (!values) return {};
  return {
    assigneeIds: values.filter((v) => v !== "none").map((v) => (v === "me" ? principal.userId : v)),
    unassigned: values.includes("none"),
  };
}

/** `source=platform|<repository id>` → repository ids and the platform flag. */
function sourceFilter(values: readonly string[] | undefined) {
  if (!values) return {};
  return { repositoryIds: values.filter((v) => v !== "platform"), platform: values.includes("platform") };
}

/** Key of the platform-native group, as `source=platform` filters it. */
const PLATFORM_SOURCE = "platform";

/** Label of the group of tasks without a value. */
const NO_VALUE: Record<TaskCountGroup, { key: string; label: string }> = {
  status: { key: "none", label: "none" },
  assignee: { key: "none", label: "Unassigned" },
  milestone: { key: "none", label: "No milestone" },
  repository: { key: PLATFORM_SOURCE, label: "Platform" },
};

export function registerTaskRoutes(app: FastifyInstance, { db }: TaskDeps): void {
  registerRoute(app, listTasksRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId, "task.read");
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      listTasks(tx, params.projectId, {
        q: query.q,
        statuses: query.status,
        priorities: query.priority,
        types: query.type,
        labels: query.label,
        ...assigneeFilter(query.assignee, principal),
        ...sourceFilter(query.source),
        milestoneIds: query.milestone_id,
        blocked: query.blocked === "true",
        agent: query.agent === "true",
        sort: parseSort(query.sort),
        offset,
        limit: query.limit,
      }),
    );
    const write = canWrite(standing);
    return {
      items: items.map((v) => toTaskBody(v, write)),
      next_cursor: nextCursor(offset, items.length, total),
      total,
    };
  });

  registerRoute(app, countTasksRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "task.read");
    const rows = await withTenant(db, tenant(principal, orgId), (tx) =>
      countTasks(
        tx,
        params.projectId,
        {
          q: query.q,
          statuses: query.status,
          priorities: query.priority,
          types: query.type,
          labels: query.label,
          ...assigneeFilter(query.assignee, principal),
          ...sourceFilter(query.source),
          milestoneIds: query.milestone_id,
          blocked: query.blocked === "true",
          agent: query.agent === "true",
        },
        query.group_by,
      ),
    );
    return {
      items: rows.map((r) => {
        if (r.key === null) return { ...NO_VALUE[query.group_by], count: r.count };
        const label = r.label ?? r.key;
        // A repository is shown by the part of `owner/name` after `/` (OQ-076).
        const shown = query.group_by === "repository" ? label.slice(label.lastIndexOf("/") + 1) : label;
        return { key: r.key, label: shown, count: r.count };
      }),
    };
  });

  registerRoute(app, createTaskRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const { orgId, resource } = await requireProject(
      db,
      principal,
      params.projectId,
      "task.write",
      WRITE_REFUSAL,
    );
    const projectId = params.projectId;
    const detail = await withTenant(db, tenant(principal, orgId), async (tx) => {
      if (body.assignee_id) await assertAssignable(tx, body.assignee_id, { ...resource, projectId });
      if (body.milestone_id) await assertMilestone(tx, body.milestone_id, projectId);
      const task = await createTask(tx, {
        organizationId: orgId,
        projectId,
        title: body.title,
        description: body.description ?? null,
        type: body.type,
        status: body.status,
        priority: body.priority ?? null,
        labels: body.labels,
        assigneeId: body.assignee_id ?? null,
        milestoneId: body.milestone_id ?? null,
        startDate: body.start_date ?? null,
        dueDate: body.due_date ?? null,
      });
      await notifyTaskChanged(tx, task, "created");
      return readTaskDetail(tx, task.id, true);
    });
    reply.code(201);
    return detail as TaskDetail;
  });

  registerRoute(app, getTaskRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireTask(db, principal, params.taskId);
    const detail = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      readTaskDetail(tx, params.taskId, canWrite(standing)),
    );
    if (!detail) throw taskNotFound();
    return detail;
  });

  registerRoute(app, updateTaskRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireTask(db, principal, params.taskId, "task.write", WRITE_REFUSAL);
    const version = ifMatchVersion(req);
    const ctx = tenant(principal, standing.orgId);
    try {
      return await withTenant(db, ctx, async (tx) => {
        const view = await getTaskView(tx, params.taskId);
        if (!view) throw taskNotFound();
        const projectId = view.task.projectId;
        assertNotSourceOwned(view, body);
        assertDatesInOrder(
          view,
          body.start_date !== undefined ? body.start_date : view.task.startDate,
          body.due_date !== undefined ? body.due_date : view.task.dueDate,
        );
        if (body.assignee_id && body.assignee_id !== view.task.assigneeId) {
          await assertAssignable(tx, body.assignee_id, { ...standing.resource, projectId });
        }
        if (body.milestone_id && body.milestone_id !== view.task.milestoneId) {
          await assertMilestone(tx, body.milestone_id, projectId);
        }
        const patch: TaskPatch = {
          title: body.title,
          description: body.description,
          type: body.type,
          status: body.status,
          priority: body.priority,
          labels: body.labels,
          assigneeId: body.assignee_id,
          milestoneId: body.milestone_id,
          startDate: body.start_date,
          dueDate: body.due_date,
        };
        const updated = await updateTask(tx, params.taskId, patch, {
          expectedVersion: version,
          via: viaOf(principal),
        });
        if (!updated) throw taskNotFound();
        if (updated.version !== view.task.version) await notifyTaskChanged(tx, updated, "updated");
        return (await readTaskDetail(tx, params.taskId, true)) as TaskDetail;
      });
    } catch (err) {
      if (err instanceof VersionConflictError) {
        const current = await withTenant(db, ctx, (tx) => readTaskDetail(tx, params.taskId, true));
        throw new HttpError("version_conflict", "The task changed since you read it", { current });
      }
      throw err;
    }
  });

  registerRoute(app, listTaskHistoryRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireTask(db, principal, params.taskId);
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, tenant(principal, orgId), (tx) =>
      listTaskVersions(tx, params.taskId, { offset, limit: query.limit }),
    );
    return { items: items.map(toVersionBody), next_cursor: nextCursor(offset, items.length, total), total };
  });

  registerRoute(app, listTaskCommentsRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireTask(db, principal, params.taskId);
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, tenant(principal, orgId), (tx) =>
      listTaskComments(tx, params.taskId, { offset, limit: query.limit }),
    );
    return { items: items.map(toCommentBody), next_cursor: nextCursor(offset, items.length, total), total };
  });

  registerRoute(app, createTaskCommentRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireTask(
      db,
      principal,
      params.taskId,
      "comment.write",
      "Your project role does not allow commenting",
    );
    const comment = await withTenant(db, tenant(principal, orgId), async (tx) => {
      const view = await getTaskView(tx, params.taskId);
      if (!view) throw taskNotFound();
      const created = await addTaskComment(tx, view.task, principal.userId, body.body, viaOf(principal));
      await notifyTaskChanged(tx, view.task, "updated");
      return created;
    });
    reply.code(201);
    return toCommentBody(comment);
  });

  registerRoute(app, addTaskDependencyRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireTask(db, principal, params.taskId, "task.write", WRITE_REFUSAL);
    try {
      return await withTenant(db, tenant(principal, orgId), async (tx) => {
        const view = await getTaskView(tx, params.taskId);
        if (!view) throw taskNotFound();
        await addTaskDependency(tx, view.task, body.blocking_task_id);
        await notifyTaskChanged(tx, view.task, "updated");
        await notifyTaskChanged(tx, { id: body.blocking_task_id, projectId: view.task.projectId }, "updated");
        return (await readTaskDetail(tx, params.taskId, true)) as TaskDetail;
      });
    } catch (err) {
      if (err instanceof DependencyTaskNotFoundError) {
        throw new HttpError("not_found", "Blocking task not found in the project");
      }
      if (err instanceof DependencyExistsError) {
        throw new HttpError("dependency_exists", "The task already blocks this one");
      }
      if (err instanceof DependencyCycleError) {
        throw new HttpError(
          "dependency_cycle",
          `The dependency would close a cycle: ${err.path.join(" → ")}`,
        );
      }
      throw err;
    }
  });

  registerRoute(app, removeTaskDependencyRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireTask(db, principal, params.taskId, "task.write", WRITE_REFUSAL);
    return withTenant(db, tenant(principal, orgId), async (tx) => {
      const view = await getTaskView(tx, params.taskId);
      if (!view) throw taskNotFound();
      if (!(await removeTaskDependency(tx, params.taskId, params.blockingTaskId))) {
        throw new HttpError("not_found", "Dependency not found");
      }
      await notifyTaskChanged(tx, view.task, "updated");
      await notifyTaskChanged(tx, { id: params.blockingTaskId, projectId: view.task.projectId }, "updated");
      return (await readTaskDetail(tx, params.taskId, true)) as TaskDetail;
    });
  });

  registerRoute(app, acceptTaskRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    assertPerson(principal);
    const { orgId } = await requireTask(db, principal, params.taskId, "task.write", WRITE_REFUSAL);
    return withTenant(db, tenant(principal, orgId), async (tx) => {
      const result = await acceptTaskAgentChange(tx, params.taskId, principal.userId);
      if (!result) throw taskNotFound();
      if (result.accepted) {
        await recordAudit(tx, {
          action: "task.accepted",
          targetType: "task",
          targetId: params.taskId,
          projectId: result.task.projectId,
          after: { agent_changed_at: result.task.agentChangedAt?.toISOString() ?? null },
        });
        await notifyTaskChanged(tx, result.task, "updated");
      }
      return (await readTaskDetail(tx, params.taskId, true)) as TaskDetail;
    });
  });

  registerRoute(app, acceptTaskCommentRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    assertPerson(principal);
    const commentNotFound = () => new HttpError("not_found", "Comment not found");
    const taskId = await findCommentTask(db, principal.userId, params.commentId);
    if (!taskId) throw commentNotFound();
    let orgId: string;
    try {
      ({ orgId } = await requireTask(db, principal, taskId, "task.write", WRITE_REFUSAL));
    } catch (err) {
      if (err instanceof HttpError && err.code === "not_found") throw commentNotFound();
      throw err;
    }
    return withTenant(db, tenant(principal, orgId), async (tx) => {
      const result = await acceptTaskComment(tx, params.commentId, principal.userId);
      if (!result) throw commentNotFound();
      if (result.accepted) {
        const view = await getTaskView(tx, taskId);
        await recordAudit(tx, {
          action: "task_comment.accepted",
          targetType: "task_comment",
          targetId: params.commentId,
          projectId: view?.task.projectId ?? null,
        });
        if (view) await notifyTaskChanged(tx, view.task, "updated");
      }
      return toCommentBody(result.comment);
    });
  });
}
