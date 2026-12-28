// Tasks (T-022, T-034): writes keep a version row per change (FR-5.5); reads embed what the task screens show.
// Comments, dependencies and the lookup past RLS for `/api/tasks/:taskId` (OQ-091 – OQ-095).
import { isDeepStrictEqual } from "node:util";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, or, type SQL, sql } from "drizzle-orm";
import { isUniqueViolation } from "./auth.js";
import { VersionConflictError } from "./organizations.js";
import { milestones, taskComments, taskDependencies, tasks, taskVersions } from "./schema/tasks.js";
import {
  organizationMembers,
  projectMembers,
  repositories,
  repositoryIntegrations,
  users,
} from "./schema/tenancy.js";
import { type TenantTransaction, withUser } from "./tenant.js";
import type { Database } from "./types.js";

export type Task = typeof tasks.$inferSelect;
export type NewTask = Omit<typeof tasks.$inferInsert, "version" | "createdAt" | "updatedAt">;

/** Fields an update may change; identity (project, integration, external id) is fixed at creation. */
const VERSIONED_FIELDS = [
  "title",
  "description",
  "type",
  "status",
  "originalStatus",
  "priority",
  "labels",
  "assigneeId",
  "assigneeExternalId",
  "parentExternalId",
  "milestoneId",
  "startDate",
  "dueDate",
  "sourcePath",
  "sourceReference",
  "sourceUrl",
  "sourceVersion",
  "sourceUpdatedAt",
] as const satisfies readonly (keyof Task)[];
type VersionedField = (typeof VERSIONED_FIELDS)[number];
export type TaskPatch = Partial<Pick<Task, VersionedField>>;

/** The event a write applies, recorded on its version row (OQ-112); absent for a platform write. */
export interface WriteOrigin {
  eventId?: string | null;
  /**
   * `agent`: an AI agent's change (MCP, or REST with an API token), which marks the task agent-generated until a
   * person accepts it (BR-012, OQ-050). Default: `source` with an event, else `user`.
   */
  via?: "user" | "agent";
}

/** Inserts a task and its version 1. */
export async function createTask(
  tx: TenantTransaction,
  values: NewTask,
  origin: WriteOrigin = {},
): Promise<Task> {
  const [task] = await tx
    .insert(tasks)
    .values({ ...values, version: 1 })
    .returning();
  if (!task) throw new Error("task insert returned no row");
  await writeVersion(
    tx,
    task,
    VERSIONED_FIELDS.filter((f) => !isEmpty(task[f])),
    origin,
  );
  return task;
}

/**
 * Applies `patch` and writes the next `task_versions` row in the same transaction (FR-5.5). The row lock
 * serializes concurrent updates. With `expectedVersion`, a task at another version throws
 * `VersionConflictError` carrying the current row. A patch that changes nothing writes nothing. Returns null
 * when the task does not exist in the current organization.
 */
export async function updateTask(
  tx: TenantTransaction,
  taskId: string,
  patch: TaskPatch,
  options: { expectedVersion?: number } & WriteOrigin = {},
): Promise<Task | null> {
  const [current] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).for("update");
  if (!current) return null;
  if (options.expectedVersion !== undefined && current.version !== options.expectedVersion) {
    throw new VersionConflictError(current);
  }

  const changed = VERSIONED_FIELDS.filter(
    (f) => patch[f] !== undefined && !isDeepStrictEqual(patch[f], current[f]),
  );
  if (changed.length === 0) return current;

  const changes = Object.fromEntries(changed.map((f) => [f, patch[f]])) as TaskPatch;
  const agent =
    options.via === "agent" ? { agentChangedAt: new Date(), acceptedBy: null, acceptedAt: null } : {};
  const [updated] = await tx
    .update(tasks)
    .set({ ...changes, ...agent, version: current.version + 1 })
    .where(eq(tasks.id, taskId))
    .returning();
  if (!updated) throw new Error("task update returned no row");
  await writeVersion(tx, updated, changed, options);
  return updated;
}

async function writeVersion(
  tx: TenantTransaction,
  task: Task,
  changedFields: VersionedField[],
  origin: WriteOrigin,
): Promise<void> {
  await tx.insert(taskVersions).values({
    eventId: origin.eventId ?? null,
    via: origin.via ?? (origin.eventId ? "source" : "user"),
    organizationId: task.organizationId,
    projectId: task.projectId,
    taskId: task.id,
    version: task.version,
    status: task.status,
    changedFields,
    snapshot: Object.fromEntries(VERSIONED_FIELDS.map((f) => [f, task[f]])),
  });
}

function isEmpty(value: unknown): boolean {
  return value === null || (Array.isArray(value) && value.length === 0);
}

/**
 * The task a source knows as `externalId`, locked for update; null when there is none. `integrationId` null
 * means a platform-native task (OQ-043).
 */
export async function findSourceTask(
  tx: TenantTransaction,
  projectId: string,
  integrationId: string | null,
  externalId: string,
): Promise<Task | null> {
  const [task] = await tx
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.projectId, projectId),
        integrationId === null ? isNull(tasks.integrationId) : eq(tasks.integrationId, integrationId),
        eq(tasks.externalId, externalId),
      ),
    )
    .for("update");
  return task ?? null;
}

/** Where at its source the change that set a field stands (BR-005). */
export interface FieldOrder {
  sequence: number | null;
  occurredAt: Date;
}

/**
 * For each field of the task: the position of the event that last changed it (OQ-112). A field last changed
 * by a platform write maps to null: its order is unknown.
 */
export async function taskFieldOrders(
  tx: TenantTransaction,
  taskId: string,
): Promise<Map<string, FieldOrder | null>> {
  const rows = await tx.execute(sql`
    select distinct on (f.field) f.field, e.sequence, e.occurred_at
    from task_versions v
    cross join lateral unnest(v.changed_fields) as f(field)
    left join project_events e on e.id = v.event_id
    where v.task_id = ${taskId}
    order by f.field, v.version desc`);
  const orders = new Map<string, FieldOrder | null>();
  for (const r of rows as unknown as Record<string, unknown>[]) {
    orders.set(
      r.field as string,
      r.occurred_at == null
        ? null
        : {
            sequence: r.sequence == null ? null : Number(r.sequence),
            occurredAt: new Date(r.occurred_at as string),
          },
    );
  }
  return orders;
}

// ---------------------------------------------------------------------------------------------------------
// Lookup past RLS

/**
 * The organization and project of a task, if the acting user is an active member of its organization
 * (`app.find_task_scope`, migration 0010); null otherwise, so nobody else learns that the task exists.
 */
export async function findTaskScope(
  db: Database,
  userId: string,
  taskId: string,
): Promise<{ orgId: string; projectId: string } | null> {
  const rows = await withUser(db, userId, (tx) =>
    tx.execute(sql`select organization_id, project_id from app.find_task_scope(${taskId})`),
  );
  const row = rows[0] as { organization_id: string; project_id: string } | undefined;
  return row ? { orgId: row.organization_id, projectId: row.project_id } : null;
}

// ---------------------------------------------------------------------------------------------------------
// Reads

/** Statuses that no longer block a dependent task. */
const FINISHED_STATUSES = ["done", "cancelled"] as const;
const finished = sql.raw(FINISHED_STATUSES.map((s) => `'${s}'`).join(", "));

const openBlockers = sql<number>`(select count(*)::int from task_dependencies d
  join tasks b on b.id = d.blocking_task_id
  where d.blocked_task_id = ${tasks.id} and b.status not in (${finished}))`;
const commentCount = sql<number>`(select count(*)::int from task_comments c where c.task_id = ${tasks.id})`;

const taskViewColumns = {
  task: tasks,
  assignee: { id: users.id, name: users.name, image: users.image },
  milestone: { id: milestones.id, name: milestones.name },
  integration: {
    id: repositoryIntegrations.id,
    adapterType: repositoryIntegrations.adapterType,
    configuration: repositoryIntegrations.configuration,
  },
  repository: { id: repositories.id, externalId: repositories.externalId },
  openBlockers,
  commentCount,
};

/** A task with what its screens show: assignee, milestone, source integration and repository, counts. */
export interface TaskView {
  task: Task;
  assignee: { id: string; name: string; image: string | null } | null;
  milestone: { id: string; name: string } | null;
  /** The source integration; null for a platform-native task. `configuration` holds authority overrides. */
  integration: { id: string; adapterType: string; configuration: unknown } | null;
  repository: { id: string; externalId: string } | null;
  /** Blocking tasks not done or cancelled. */
  openBlockers: number;
  commentCount: number;
}

function selectTaskViews(tx: TenantTransaction) {
  return tx
    .select(taskViewColumns)
    .from(tasks)
    .leftJoin(users, eq(users.id, tasks.assigneeId))
    .leftJoin(milestones, eq(milestones.id, tasks.milestoneId))
    .leftJoin(repositoryIntegrations, eq(repositoryIntegrations.id, tasks.integrationId))
    .leftJoin(repositories, eq(repositories.id, repositoryIntegrations.repositoryId));
}

export const TASK_SORT_FIELDS = ["updated_at", "due_date", "priority", "title", "status"] as const;
export type TaskSortField = (typeof TASK_SORT_FIELDS)[number];

const SORT_COLUMNS: Record<TaskSortField, SQL> = {
  updated_at: sql`${tasks.updatedAt}`,
  due_date: sql`${tasks.dueDate}`,
  priority: sql`array_position(array['low','medium','high','urgent']::text[], ${tasks.priority})`,
  title: sql`lower(${tasks.title})`,
  status: sql`array_position(array['backlog','todo','in_progress','in_review','blocked','done','cancelled']::text[], ${tasks.status})`,
};

export interface TaskFilter {
  /** Matches title or external id, case-insensitive. */
  q?: string;
  statuses?: readonly string[];
  priorities?: readonly string[];
  types?: readonly string[];
  /** Tasks carrying any of these labels. */
  labels?: readonly string[];
  assigneeIds?: readonly string[];
  /** With `assigneeIds`: also (or only) tasks without assignee. */
  unassigned?: boolean;
  /** Tasks from these repositories' integrations. */
  repositoryIds?: readonly string[];
  /** With `repositoryIds`: also (or only) platform-native tasks. */
  platform?: boolean;
  milestoneIds?: readonly string[];
  /** Only tasks with status `blocked` or an open blocking task. */
  blocked?: boolean;
  /** Only tasks whose last agent change waits for a person (BR-012, OQ-050). */
  agent?: boolean;
  sort?: { field: TaskSortField; direction: "asc" | "desc" };
  offset?: number;
  limit?: number;
}

function escapeLike(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** The filters on a task's own fields, shared by the task list and the schedule (T-078: same filters as the board). */
export type TaskAttributeFilter = Pick<
  TaskFilter,
  "q" | "priorities" | "types" | "labels" | "blocked" | "agent"
>;

export function taskAttributeConditions(filter: TaskAttributeFilter): (SQL | undefined)[] {
  const conditions: (SQL | undefined)[] = [];
  if (filter.q) {
    const pattern = escapeLike(filter.q);
    conditions.push(or(sql`${tasks.title} ilike ${pattern}`, sql`${tasks.externalId} ilike ${pattern}`));
  }
  if (filter.priorities?.length) conditions.push(inArray(tasks.priority, [...filter.priorities]));
  if (filter.types?.length) conditions.push(inArray(tasks.type, [...filter.types]));
  if (filter.labels?.length) {
    conditions.push(sql`${tasks.labels} && ${sql.param([...filter.labels])}::text[]`);
  }
  if (filter.blocked) conditions.push(or(eq(tasks.status, "blocked"), sql`${openBlockers} > 0`));
  if (filter.agent) conditions.push(and(isNotNull(tasks.agentChangedAt), isNull(tasks.acceptedAt)));
  return conditions;
}

function taskWhere(projectId: string, filter: TaskFilter): SQL | undefined {
  const conditions: (SQL | undefined)[] = [
    eq(tasks.projectId, projectId),
    ...taskAttributeConditions(filter),
  ];
  if (filter.statuses?.length) conditions.push(inArray(tasks.status, [...filter.statuses]));
  if (filter.assigneeIds?.length || filter.unassigned) {
    conditions.push(
      or(
        filter.assigneeIds?.length ? inArray(tasks.assigneeId, [...filter.assigneeIds]) : undefined,
        filter.unassigned ? isNull(tasks.assigneeId) : undefined,
      ),
    );
  }
  if (filter.repositoryIds?.length || filter.platform) {
    conditions.push(
      or(
        filter.repositoryIds?.length
          ? sql`${tasks.integrationId} in (select ri.id from repository_integrations ri
              where ri.repository_id in (${sql.join(
                filter.repositoryIds.map((id) => sql`${id}::uuid`),
                sql`, `,
              )}))`
          : undefined,
        filter.platform ? isNull(tasks.integrationId) : undefined,
      ),
    );
  }
  if (filter.milestoneIds?.length) conditions.push(inArray(tasks.milestoneId, [...filter.milestoneIds]));
  return and(...conditions);
}

/** One page of a project's tasks matching the filter, and their number. */
export async function listTasks(
  tx: TenantTransaction,
  projectId: string,
  filter: TaskFilter = {},
): Promise<{ items: TaskView[]; total: number }> {
  const where = taskWhere(projectId, filter);
  const { field, direction } = filter.sort ?? { field: "updated_at", direction: "desc" };
  const items = await selectTaskViews(tx)
    .where(where)
    .orderBy(
      sql`${SORT_COLUMNS[field]} ${sql.raw(direction)} nulls last`,
      (direction === "asc" ? asc : desc)(tasks.id),
    )
    .offset(filter.offset ?? 0)
    .limit(filter.limit ?? 50);
  const [counted] = await tx.select({ total: count() }).from(tasks).where(where);
  return { items, total: counted?.total ?? 0 };
}

export const TASK_COUNT_GROUPS = ["status", "assignee", "repository", "milestone"] as const;
export type TaskCountGroup = (typeof TASK_COUNT_GROUPS)[number];

/** One group of `countTasks`: `key` null for tasks without assignee, milestone or repository. */
export interface TaskCountRow {
  key: string | null;
  label: string | null;
  count: number;
}

/**
 * The number of tasks matching the filter per status, assignee, repository or milestone (R-11). Statuses come
 * in canonical order, other groups by count, largest first, then label.
 */
export async function countTasks(
  tx: TenantTransaction,
  projectId: string,
  filter: Omit<TaskFilter, "sort" | "offset" | "limit">,
  groupBy: TaskCountGroup,
): Promise<TaskCountRow[]> {
  const where = taskWhere(projectId, filter);
  const n = sql<number>`count(*)::int`;
  if (groupBy === "status") {
    const rows = await tx
      .select({ key: tasks.status, count: n })
      .from(tasks)
      .where(where)
      .groupBy(tasks.status)
      .orderBy(SORT_COLUMNS.status);
    return rows.map((r) => ({ key: r.key, label: r.key, count: r.count }));
  }
  const group = COUNT_GROUPS[groupBy];
  const rows = await tx.execute(sql`
    select ${group.key}::text as key, ${group.label} as label, count(*)::int as count
    from tasks ${group.join}
    where ${where}
    group by 1, 2
    order by 3 desc, 2 asc nulls last`);
  return (rows as unknown as TaskCountRow[]).map((r) => ({ key: r.key, label: r.label, count: r.count }));
}

const COUNT_GROUPS: Record<Exclude<TaskCountGroup, "status">, { key: SQL; label: SQL; join: SQL }> = {
  assignee: {
    key: sql`users.id`,
    label: sql`users.name`,
    join: sql`left join users on users.id = tasks.assignee_id`,
  },
  milestone: {
    key: sql`milestones.id`,
    label: sql`milestones.name`,
    join: sql`left join milestones on milestones.id = tasks.milestone_id`,
  },
  repository: {
    key: sql`repositories.id`,
    label: sql`repositories.external_id`,
    join: sql`left join repository_integrations on repository_integrations.id = tasks.integration_id
      left join repositories on repositories.id = repository_integrations.repository_id`,
  },
};

/** One task of the current organization, or null. */
export async function getTaskView(tx: TenantTransaction, taskId: string): Promise<TaskView | null> {
  const [row] = await selectTaskViews(tx).where(eq(tasks.id, taskId));
  return row ?? null;
}

/** A task on the other end of a dependency. */
export interface TaskLink {
  id: string;
  title: string;
  status: string;
  externalId: string | null;
}

/** The tasks blocking `taskId` and those it blocks (FR-5.4), by title. */
export async function getTaskDependencies(
  tx: TenantTransaction,
  taskId: string,
): Promise<{ blockedBy: TaskLink[]; blocks: TaskLink[] }> {
  const link = { id: tasks.id, title: tasks.title, status: tasks.status, externalId: tasks.externalId };
  const [blockedBy, blocks] = await Promise.all([
    tx
      .select(link)
      .from(taskDependencies)
      .innerJoin(tasks, eq(tasks.id, taskDependencies.blockingTaskId))
      .where(eq(taskDependencies.blockedTaskId, taskId))
      .orderBy(asc(sql`lower(${tasks.title})`), asc(tasks.id)),
    tx
      .select(link)
      .from(taskDependencies)
      .innerJoin(tasks, eq(tasks.id, taskDependencies.blockedTaskId))
      .where(eq(taskDependencies.blockingTaskId, taskId))
      .orderBy(asc(sql`lower(${tasks.title})`), asc(tasks.id)),
  ]);
  return { blockedBy, blocks };
}

/** One row of a task's history, with the snapshot of the version before it (null for version 1). */
export interface TaskVersionEntry {
  version: number;
  status: string;
  changedFields: string[];
  snapshot: Record<string, unknown>;
  previous: Record<string, unknown> | null;
  changedBy: { id: string; name: string } | null;
  /** `user`, `agent` or `source` (OQ-050). */
  via: string;
  createdAt: Date;
}

/** One page of a task's history, newest first, and the number of versions (FR-5.5). */
export async function listTaskVersions(
  tx: TenantTransaction,
  taskId: string,
  page: { offset?: number; limit?: number } = {},
): Promise<{ items: TaskVersionEntry[]; total: number }> {
  const rows = await tx.execute(sql`
    select v.version, v.status, v.changed_fields, v.snapshot, v.previous, v.via, v.created_at,
           u.id as user_id, u.name as user_name
    from (
      select tv.*, lag(tv.snapshot) over (order by tv.version) as previous
      from task_versions tv where tv.task_id = ${taskId}
    ) v
    left join users u on u.id = v.changed_by
    order by v.version desc
    offset ${page.offset ?? 0} limit ${page.limit ?? 50}`);
  const [counted] = await tx
    .select({ total: count() })
    .from(taskVersions)
    .where(eq(taskVersions.taskId, taskId));
  const items = (rows as unknown as Record<string, unknown>[]).map((r) => ({
    version: r.version as number,
    status: r.status as string,
    changedFields: r.changed_fields as string[],
    snapshot: r.snapshot as Record<string, unknown>,
    previous: (r.previous as Record<string, unknown> | null) ?? null,
    changedBy: r.user_id ? { id: r.user_id as string, name: r.user_name as string } : null,
    via: r.via as string,
    createdAt: new Date(r.created_at as string),
  }));
  return { items, total: counted?.total ?? 0 };
}

// ---------------------------------------------------------------------------------------------------------
// Checks the API makes before a write

/** The user's membership in the current organization and their role in the project, if any (OQ-093). */
export async function getUserStanding(
  tx: TenantTransaction,
  userId: string,
  projectId: string,
): Promise<{ role: string; status: string; projectRole: string | null } | null> {
  const [row] = await tx
    .select({
      role: organizationMembers.role,
      status: organizationMembers.status,
      projectRole: projectMembers.role,
    })
    .from(organizationMembers)
    .leftJoin(
      projectMembers,
      and(eq(projectMembers.userId, organizationMembers.userId), eq(projectMembers.projectId, projectId)),
    )
    .where(
      and(
        eq(organizationMembers.organizationId, sql`app.current_org_id()`),
        eq(organizationMembers.userId, userId),
      ),
    );
  return row ?? null;
}

/** Whether the milestone belongs to the project. */
export async function milestoneInProject(
  tx: TenantTransaction,
  milestoneId: string,
  projectId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: milestones.id })
    .from(milestones)
    .where(and(eq(milestones.id, milestoneId), eq(milestones.projectId, projectId)));
  return row !== undefined;
}

// ---------------------------------------------------------------------------------------------------------
// Comments (FR-5.3)

export interface TaskComment {
  id: string;
  author: { id: string; name: string; image: string | null };
  body: string;
  /** `agent`: agent-generated until accepted (BR-012, OQ-050). */
  createdVia: string;
  acceptedBy: string | null;
  acceptedAt: Date | null;
  createdAt: Date;
}

const commentColumns = {
  id: taskComments.id,
  author: { id: users.id, name: users.name, image: users.image },
  body: taskComments.body,
  createdVia: taskComments.createdVia,
  acceptedBy: taskComments.acceptedBy,
  acceptedAt: taskComments.acceptedAt,
  createdAt: taskComments.createdAt,
};

/** One page of a task's comments, oldest first, and their number (OQ-091). */
export async function listTaskComments(
  tx: TenantTransaction,
  taskId: string,
  page: { offset?: number; limit?: number } = {},
): Promise<{ items: TaskComment[]; total: number }> {
  const where = eq(taskComments.taskId, taskId);
  const items = await tx
    .select(commentColumns)
    .from(taskComments)
    .innerJoin(users, eq(users.id, taskComments.authorId))
    .where(where)
    .orderBy(asc(taskComments.createdAt), asc(taskComments.id))
    .offset(page.offset ?? 0)
    .limit(page.limit ?? 50);
  const [counted] = await tx.select({ total: count() }).from(taskComments).where(where);
  return { items, total: counted?.total ?? 0 };
}

/** Adds a comment by `authorId` to a task of the current organization. */
export async function addTaskComment(
  tx: TenantTransaction,
  task: Pick<Task, "id" | "projectId" | "organizationId">,
  authorId: string,
  body: string,
  via: "user" | "agent" = "user",
): Promise<TaskComment> {
  const [row] = await tx
    .insert(taskComments)
    .values({
      organizationId: task.organizationId,
      projectId: task.projectId,
      taskId: task.id,
      authorId,
      body,
      createdVia: via,
    })
    .returning({ id: taskComments.id });
  if (!row) throw new Error("comment insert returned no row");
  const [comment] = await tx
    .select(commentColumns)
    .from(taskComments)
    .innerJoin(users, eq(users.id, taskComments.authorId))
    .where(eq(taskComments.id, row.id));
  return comment as TaskComment;
}

/**
 * A person accepts the task's last agent change (BR-012, OQ-050). Null when the task does not exist; the task
 * unchanged when it has no agent change waiting.
 */
export async function acceptTaskAgentChange(
  tx: TenantTransaction,
  taskId: string,
  userId: string,
): Promise<{ task: Task; accepted: boolean } | null> {
  const [accepted] = await tx
    .update(tasks)
    .set({ acceptedBy: userId, acceptedAt: new Date() })
    .where(and(eq(tasks.id, taskId), isNotNull(tasks.agentChangedAt), isNull(tasks.acceptedAt)))
    .returning();
  if (accepted) return { task: accepted, accepted: true };
  const [task] = await tx.select().from(tasks).where(eq(tasks.id, taskId));
  return task ? { task, accepted: false } : null;
}

/**
 * The comment's task, past RLS, when the user is an active member of its organization (as `findTaskScope`); for
 * `/api/comments/:commentId/*`, which names no organization.
 */
export async function findCommentTask(
  db: Database,
  userId: string,
  commentId: string,
): Promise<string | null> {
  const rows = await withUser(db, userId, (tx) =>
    tx.execute(sql`select app.find_comment_task(${commentId}) as task_id`),
  );
  return ((rows[0] as { task_id: string | null } | undefined)?.task_id ?? null) as string | null;
}

/** A person accepts an agent comment; a comment already accepted, or not an agent's, is returned unchanged. */
export async function acceptTaskComment(
  tx: TenantTransaction,
  commentId: string,
  userId: string,
): Promise<{ comment: TaskComment; accepted: boolean } | null> {
  const updated = await tx
    .update(taskComments)
    .set({ acceptedBy: userId, acceptedAt: new Date() })
    .where(
      and(
        eq(taskComments.id, commentId),
        eq(taskComments.createdVia, "agent"),
        isNull(taskComments.acceptedAt),
      ),
    )
    .returning({ id: taskComments.id });
  const [comment] = await tx
    .select(commentColumns)
    .from(taskComments)
    .innerJoin(users, eq(users.id, taskComments.authorId))
    .where(eq(taskComments.id, commentId));
  return comment ? { comment: comment as TaskComment, accepted: updated.length > 0 } : null;
}

// ---------------------------------------------------------------------------------------------------------
// Dependencies (FR-5.4)

/** The blocking task is not a task of the blocked task's project (OQ-092). */
export class DependencyTaskNotFoundError extends Error {
  constructor() {
    super("blocking task not found in the project");
    this.name = "DependencyTaskNotFoundError";
  }
}

/** The dependency exists already (OQ-092). */
export class DependencyExistsError extends Error {
  constructor() {
    super("dependency exists");
    this.name = "DependencyExistsError";
  }
}

/** The dependency would close a cycle; `path` runs from the new blocking task back to itself (OQ-092). */
export class DependencyCycleError extends Error {
  constructor(readonly path: string[]) {
    super(`dependency cycle: ${path.join(" → ")}`);
    this.name = "DependencyCycleError";
  }
}

/**
 * Makes `blockingTaskId` block `blockedTask`. A transaction-scoped advisory lock per project serializes
 * dependency writes, so two concurrent additions cannot close a cycle between them. Throws
 * `DependencyTaskNotFoundError`, `DependencyExistsError` or `DependencyCycleError`.
 */
export async function addTaskDependency(
  tx: TenantTransaction,
  blockedTask: Pick<Task, "id" | "projectId" | "organizationId">,
  blockingTaskId: string,
): Promise<void> {
  const { id: blockedTaskId, projectId } = blockedTask;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`task_dependencies:${projectId}`}, 0))`,
  );
  const [blocking] = await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.id, blockingTaskId), eq(tasks.projectId, projectId)));
  if (!blocking) throw new DependencyTaskNotFoundError();
  if (blockingTaskId === blockedTaskId) throw new DependencyCycleError([blockedTaskId, blockedTaskId]);

  const [existing] = await tx
    .select({ id: taskDependencies.id })
    .from(taskDependencies)
    .where(
      and(
        eq(taskDependencies.blockingTaskId, blockingTaskId),
        eq(taskDependencies.blockedTaskId, blockedTaskId),
      ),
    );
  if (existing) throw new DependencyExistsError();

  // A path blocked → … → blocking along existing edges would, with the new edge, form a cycle.
  const cycle = await tx.execute(sql`
    with recursive walk(task_id, path) as (
      select d.blocked_task_id, array[d.blocking_task_id, d.blocked_task_id]
      from task_dependencies d
      where d.blocking_task_id = ${blockedTaskId} and d.project_id = ${projectId}
      union all
      select d.blocked_task_id, w.path || d.blocked_task_id
      from task_dependencies d
      join walk w on d.blocking_task_id = w.task_id
      where d.project_id = ${projectId} and not d.blocked_task_id = any(w.path)
    )
    select path from walk where task_id = ${blockingTaskId} limit 1`);
  const found = cycle[0] as { path: string[] } | undefined;
  if (found) throw new DependencyCycleError([blockingTaskId, ...found.path]);

  try {
    await tx.insert(taskDependencies).values({
      organizationId: blockedTask.organizationId,
      projectId,
      blockingTaskId,
      blockedTaskId,
    });
  } catch (err) {
    if (isUniqueViolation(err, "task_dependencies_pair_key")) throw new DependencyExistsError();
    throw err;
  }
}

/** Removes the dependency; false when there was none. */
export async function removeTaskDependency(
  tx: TenantTransaction,
  blockedTaskId: string,
  blockingTaskId: string,
): Promise<boolean> {
  const removed = await tx
    .delete(taskDependencies)
    .where(
      and(
        eq(taskDependencies.blockingTaskId, blockingTaskId),
        eq(taskDependencies.blockedTaskId, blockedTaskId),
      ),
    )
    .returning({ id: taskDependencies.id });
  return removed.length > 0;
}
