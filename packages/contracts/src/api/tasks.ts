// Tasks (T-034, FR-5.1 – FR-5.5, FR-8.3, OQ-035, OQ-091 – OQ-095). Anyone who reads the project reads its tasks;
// `task.write` changes them, `comment.write` comments. A synchronized task's fields are owned by its source:
// `editable_fields` names what the caller may change, and a write to any other field answers `422 source_owned`.
import { z } from "zod";
import { CanonicalTaskStatus } from "../enums.js";
import { ListQuery, listOf, repeated, sortBy } from "./list.js";
import { defineRoute } from "./route.js";

const ProjectParams = z.object({ projectId: z.uuid() });
const TaskParams = z.object({ taskId: z.uuid() });
const DependencyParams = TaskParams.extend({ blockingTaskId: z.uuid() });

/** A calendar date, `YYYY-MM-DD`. */
const CalendarDate = z.iso.date();

export const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export const TaskPriority = z.enum(TASK_PRIORITIES);
export type TaskPriority = z.infer<typeof TaskPriority>;

export const TASK_TYPES = ["task", "bug"] as const;
export const TaskType = z.enum(TASK_TYPES);
export type TaskType = z.infer<typeof TaskType>;

/** Fields `PATCH /api/tasks/:taskId` takes; `editable_fields` is a subset of these. */
export const TASK_EDITABLE_FIELDS = [
  "title",
  "description",
  "type",
  "status",
  "priority",
  "labels",
  "assignee_id",
  "milestone_id",
  "start_date",
  "due_date",
] as const;
export type TaskEditableField = (typeof TASK_EDITABLE_FIELDS)[number];

const TaskTitle = z.string().trim().min(1).max(500);
const TaskDescription = z.string().max(50_000);
const Label = z.string().trim().min(1).max(50);
const Labels = z.array(Label).max(30);

const UserSummary = z.object({ id: z.uuid(), name: z.string(), image: z.string().nullable() });

/** Where a task comes from (FR-2.14): the platform, or a repository integration's source. */
export const TaskSource = z.object({
  /** `platform` for a platform-native task, else the integration's adapter type (e.g. `markdown`). */
  type: z.string(),
  integration_id: z.uuid().nullable(),
  repository: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  path: z.string().nullable(),
  reference: z.string().nullable(),
  url: z.string().nullable(),
  /** Version or commit at the source. */
  version: z.string().nullable(),
  updated_at: z.iso.datetime({ offset: true }).nullable(),
});
export type TaskSource = z.infer<typeof TaskSource>;

/**
 * An AI agent's write (MCP, or REST with an API token), agent-generated until a person accepts it (BR-012, OQ-050):
 * null for anything a person or a source wrote.
 */
export const AgentMark = z.object({
  /** The agent's latest change (a task) or the creation (a comment, a document). */
  changed_at: z.iso.datetime({ offset: true }),
  /** Null while it waits for a person. */
  accepted_at: z.iso.datetime({ offset: true }).nullable(),
  /** The accepting user's id. */
  accepted_by: z.uuid().nullable(),
});
export type AgentMark = z.infer<typeof AgentMark>;

export const Task = z.object({
  id: z.uuid(),
  project_id: z.uuid(),
  external_id: z.string().nullable(),
  title: z.string(),
  description: z.string().nullable(),
  type: TaskType,
  status: CanonicalTaskStatus,
  /** The source's own status (FR-3.10); null for a platform-native task. */
  original_status: z.string().nullable(),
  priority: TaskPriority.nullable(),
  labels: z.array(z.string()),
  assignee: UserSummary.nullable(),
  milestone: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  start_date: CalendarDate.nullable(),
  due_date: CalendarDate.nullable(),
  source: TaskSource,
  /** Status `blocked`, or a blocking task not done or cancelled. */
  is_blocked: z.boolean(),
  /** Blocking tasks not done or cancelled. */
  blocked_by_count: z.number().int().nonnegative(),
  comment_count: z.number().int().nonnegative(),
  /** Fields the caller may change: source ownership and their permission (FR-8.3). */
  editable_fields: z.array(z.enum(TASK_EDITABLE_FIELDS)),
  /** The last change was an agent's (BR-012). */
  agent: AgentMark.nullable(),
  version: z.number().int().positive(),
  created_at: z.iso.datetime({ offset: true }),
  updated_at: z.iso.datetime({ offset: true }),
});
export type Task = z.infer<typeof Task>;

/** A task on the other end of a dependency. */
export const TaskLink = z.object({
  id: z.uuid(),
  title: z.string(),
  status: CanonicalTaskStatus,
  external_id: z.string().nullable(),
});
export type TaskLink = z.infer<typeof TaskLink>;

/** Who owns a field: the task's source, or the platform (FR-8.3). */
export const FieldOwner = z.enum(["source", "platform"]);

/**
 * One task with its dependencies (FR-5.4, OQ-091) and per-field ownership (R-12): `lock_reason` explains each
 * source-owned field, for the lock tooltip.
 */
export const TaskDetail = Task.extend({
  field_ownership: z.record(z.enum(TASK_EDITABLE_FIELDS), FieldOwner),
  lock_reason: z.record(z.enum(TASK_EDITABLE_FIELDS), z.string()),
  dependencies: z.object({
    /** Tasks this task blocks. */
    blocking: z.array(TaskLink),
    /** Tasks that block this task. */
    blocked_by: z.array(TaskLink),
  }),
});
export type TaskDetail = z.infer<typeof TaskDetail>;

export const TASK_SORT_FIELDS = ["updated_at", "due_date", "priority", "title", "status"] as const;

export const ListTasksQuery = ListQuery.extend({
  /** Matches title or external id, case-insensitive. */
  q: z.string().trim().min(1).max(200).optional(),
  status: repeated(CanonicalTaskStatus).optional(),
  priority: repeated(TaskPriority).optional(),
  type: repeated(TaskType).optional(),
  /** Tasks carrying any of the labels. */
  label: repeated(Label).optional(),
  /** A user id, `me` (the caller) or `none` (unassigned). */
  assignee: repeated(z.union([z.literal("me"), z.literal("none"), z.uuid()])).optional(),
  /** A repository id, or `platform` for platform-native tasks. */
  source: repeated(z.union([z.literal("platform"), z.uuid()])).optional(),
  milestone_id: repeated(z.uuid()).optional(),
  /** `true`: only blocked tasks (see `is_blocked`). */
  blocked: z.enum(["true", "false"]).optional(),
  /** `true`: only tasks whose last change was an agent's, not yet accepted (`agent.accepted_at` null; BR-012). */
  agent: z.enum(["true", "false"]).optional(),
  sort: sortBy(TASK_SORT_FIELDS).default("-updated_at"),
});
export type ListTasksQuery = z.infer<typeof ListTasksQuery>;

const datesInOrder = (b: { start_date?: string | null; due_date?: string | null }) =>
  !b.start_date || !b.due_date || b.due_date >= b.start_date;
const DATES_IN_ORDER = { message: "due_date is before start_date", path: ["due_date"] };

/** A platform-native task (OQ-095): no source fields; synchronized tasks come from adapters. */
export const CreateTaskBody = z
  .object({
    title: TaskTitle,
    description: TaskDescription.nullable().optional(),
    type: TaskType.default("task"),
    status: CanonicalTaskStatus.default("backlog"),
    priority: TaskPriority.nullable().optional(),
    labels: Labels.default([]),
    /** An active organization member who may read the project (OQ-093). */
    assignee_id: z.uuid().nullable().optional(),
    milestone_id: z.uuid().nullable().optional(),
    start_date: CalendarDate.nullable().optional(),
    due_date: CalendarDate.nullable().optional(),
  })
  .refine(datesInOrder, DATES_IN_ORDER);
export type CreateTaskBody = z.infer<typeof CreateTaskBody>;

/**
 * Send with `If-Match: <version>`. `null` clears an optional field. A field outside `editable_fields` whose value
 * differs from the current one answers `422 source_owned` (FR-8.3).
 */
export const UpdateTaskBody = z
  .object({
    title: TaskTitle.optional(),
    description: TaskDescription.nullable().optional(),
    type: TaskType.optional(),
    status: CanonicalTaskStatus.optional(),
    priority: TaskPriority.nullable().optional(),
    labels: Labels.optional(),
    assignee_id: z.uuid().nullable().optional(),
    milestone_id: z.uuid().nullable().optional(),
    start_date: CalendarDate.nullable().optional(),
    due_date: CalendarDate.nullable().optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Give at least one field" })
  .refine(datesInOrder, DATES_IN_ORDER);
export type UpdateTaskBody = z.infer<typeof UpdateTaskBody>;

/** One version of a task (FR-5.5): the changed fields, each with its value before and after. */
export const TaskVersion = z.object({
  version: z.number().int().positive(),
  status: CanonicalTaskStatus,
  changed_fields: z.array(z.string()),
  /** One entry per changed field; `before` is null at version 1. */
  changes: z.array(z.object({ field: z.string(), before: z.unknown(), after: z.unknown() })),
  /** The user who made the change, `agent` when through an AI agent (their token); `system` for a synchronization. */
  actor: z.object({
    type: z.enum(["user", "agent", "system"]),
    id: z.uuid().nullable(),
    name: z.string().nullable(),
  }),
  created_at: z.iso.datetime({ offset: true }),
});
export type TaskVersion = z.infer<typeof TaskVersion>;

export const TaskComment = z.object({
  id: z.uuid(),
  author: UserSummary,
  /** Markdown. */
  body: z.string(),
  /** Written by an AI agent (BR-012). */
  agent: AgentMark.nullable(),
  created_at: z.iso.datetime({ offset: true }),
});
export type TaskComment = z.infer<typeof TaskComment>;

export const CreateTaskCommentBody = z.object({ body: z.string().trim().min(1).max(20_000) });
export type CreateTaskCommentBody = z.infer<typeof CreateTaskCommentBody>;

export const AddTaskDependencyBody = z.object({ blocking_task_id: z.uuid() });
export type AddTaskDependencyBody = z.infer<typeof AddTaskDependencyBody>;

export const TASK_COUNT_GROUPS = ["status", "assignee", "repository", "milestone"] as const;

/** The list's filters plus the grouping (R-11). */
export const CountTasksQuery = ListTasksQuery.omit({ cursor: true, limit: true, sort: true }).extend({
  group_by: z.enum(TASK_COUNT_GROUPS),
});
export type CountTasksQuery = z.infer<typeof CountTasksQuery>;

/** One group: `key` is the status, user, repository or milestone id; `none` / `platform` for no value. */
export const TaskCount = z.object({
  key: z.string(),
  label: z.string(),
  count: z.number().int().nonnegative(),
});
export type TaskCount = z.infer<typeof TaskCount>;

export const listTasksRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/tasks",
  operationId: "listTasks",
  summary: "The project's tasks, filtered and sorted, with the total (anyone who may read the project)",
  tag: "tasks",
  auth: "member",
  params: ProjectParams,
  query: ListTasksQuery,
  responses: { 200: listOf(Task) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const countTasksRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/tasks/counts",
  operationId: "countTasks",
  summary: "Task counts grouped by status, assignee, repository or milestone, with the list's filters (R-11)",
  tag: "tasks",
  auth: "member",
  params: ProjectParams,
  query: CountTasksQuery,
  responses: { 200: z.object({ items: z.array(TaskCount) }) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const createTaskRoute = defineRoute({
  method: "POST",
  path: "/api/projects/:projectId/tasks",
  operationId: "createTask",
  summary: "Create a platform-native task (task.write; OQ-095)",
  tag: "tasks",
  auth: "member",
  params: ProjectParams,
  body: CreateTaskBody,
  responses: { 201: TaskDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const getTaskRoute = defineRoute({
  method: "GET",
  path: "/api/tasks/:taskId",
  operationId: "getTask",
  summary: "One task with its dependencies and the fields the caller may change",
  tag: "tasks",
  auth: "member",
  params: TaskParams,
  responses: { 200: TaskDetail },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const updateTaskRoute = defineRoute({
  method: "PATCH",
  path: "/api/tasks/:taskId",
  operationId: "updateTask",
  summary: "Change task fields; needs If-Match; source-owned fields refused (task.write; FR-8.3)",
  tag: "tasks",
  auth: "member",
  params: TaskParams,
  body: UpdateTaskBody,
  responses: { 200: TaskDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "version_conflict", "source_owned"],
});

export const listTaskHistoryRoute = defineRoute({
  method: "GET",
  path: "/api/tasks/:taskId/history",
  operationId: "listTaskHistory",
  summary: "The task's versions, newest first (FR-5.5, OQ-091)",
  tag: "tasks",
  auth: "member",
  params: TaskParams,
  query: ListQuery,
  responses: { 200: listOf(TaskVersion) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const listTaskCommentsRoute = defineRoute({
  method: "GET",
  path: "/api/tasks/:taskId/comments",
  operationId: "listTaskComments",
  summary: "The task's comments, oldest first (FR-5.3, OQ-091)",
  tag: "tasks",
  auth: "member",
  params: TaskParams,
  query: ListQuery,
  responses: { 200: listOf(TaskComment) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const createTaskCommentRoute = defineRoute({
  method: "POST",
  path: "/api/tasks/:taskId/comments",
  operationId: "createTaskComment",
  summary: "Comment on a task, platform-native or synchronized (comment.write; OQ-094)",
  tag: "tasks",
  auth: "member",
  params: TaskParams,
  body: CreateTaskCommentBody,
  responses: { 201: TaskComment },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const addTaskDependencyRoute = defineRoute({
  method: "POST",
  path: "/api/tasks/:taskId/dependencies",
  operationId: "addTaskDependency",
  summary: "Make another task of the project block this one; cycles refused (task.write; FR-5.4, OQ-092)",
  tag: "tasks",
  auth: "member",
  params: TaskParams,
  body: AddTaskDependencyBody,
  responses: { 200: TaskDetail },
  errors: [
    "validation_failed",
    "unauthorized",
    "forbidden",
    "not_found",
    "dependency_exists",
    "dependency_cycle",
  ],
});

export const removeTaskDependencyRoute = defineRoute({
  method: "DELETE",
  path: "/api/tasks/:taskId/dependencies/:blockingTaskId",
  operationId: "removeTaskDependency",
  summary: "Remove a dependency (task.write)",
  tag: "tasks",
  auth: "member",
  params: DependencyParams,
  responses: { 200: TaskDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const acceptTaskRoute = defineRoute({
  method: "POST",
  path: "/api/tasks/:taskId/accept",
  operationId: "acceptTask",
  summary:
    "Accept the task's last agent change: no longer agent-generated; audited (task.write; R-17, OQ-050)",
  tag: "tasks",
  auth: "member",
  params: TaskParams,
  responses: { 200: TaskDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const acceptTaskCommentRoute = defineRoute({
  method: "POST",
  path: "/api/comments/:commentId/accept",
  operationId: "acceptTaskComment",
  summary: "Accept an agent comment; audited (task.write on its task; R-17, OQ-050)",
  tag: "tasks",
  auth: "member",
  params: z.object({ commentId: z.uuid() }),
  responses: { 200: TaskComment },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const TASK_ROUTES = [
  listTasksRoute,
  countTasksRoute,
  createTaskRoute,
  getTaskRoute,
  updateTaskRoute,
  listTaskHistoryRoute,
  listTaskCommentsRoute,
  createTaskCommentRoute,
  addTaskDependencyRoute,
  removeTaskDependencyRoute,
  acceptTaskRoute,
  acceptTaskCommentRoute,
] as const;
