// Milestones, schedule and progress reads (T-117, R-19 – R-21, OQ-035, OQ-107, OQ-108). Every function runs in the
// project's organization's tenant context; the API checks the caller's grants before calling.
import { and, asc, eq, inArray, isNull, max, or, type SQL, sql } from "drizzle-orm";
import { VersionConflictError } from "./organizations.js";
import { approvals } from "./schema/collaboration.js";
import { milestones, taskDependencies, tasks } from "./schema/tasks.js";
import { repositories, repositoryIntegrations, users } from "./schema/tenancy.js";
import { type TaskAttributeFilter, taskAttributeConditions } from "./tasks.js";
import type { TenantTransaction } from "./tenant.js";

export type Milestone = typeof milestones.$inferSelect;

export interface MilestoneView {
  milestone: Milestone;
  /** Done tasks, and all but cancelled ones (OQ-107). */
  done: number;
  total: number;
}

const doneCount = sql<number>`(select count(*)::int from tasks t
  where t.milestone_id = "milestones"."id" and t.status = 'done')`;
const totalCount = sql<number>`(select count(*)::int from tasks t
  where t.milestone_id = "milestones"."id" and t.status <> 'cancelled')`;

/** The project's milestones by position, with task counts. */
export async function listMilestones(
  tx: TenantTransaction,
  projectId: string,
  statuses?: readonly string[],
): Promise<MilestoneView[]> {
  return tx
    .select({ milestone: milestones, done: doneCount, total: totalCount })
    .from(milestones)
    .where(
      and(
        eq(milestones.projectId, projectId),
        statuses?.length ? inArray(milestones.status, [...statuses]) : undefined,
      ),
    )
    .orderBy(asc(milestones.position), asc(milestones.createdAt), asc(milestones.id))
    .limit(100);
}

export async function getMilestoneView(
  tx: TenantTransaction,
  projectId: string,
  milestoneId: string,
): Promise<MilestoneView | null> {
  const [row] = await tx
    .select({ milestone: milestones, done: doneCount, total: totalCount })
    .from(milestones)
    .where(and(eq(milestones.projectId, projectId), eq(milestones.id, milestoneId)));
  return row ?? null;
}

export interface NewMilestone {
  organizationId: string;
  projectId: string;
  name: string;
  description?: string | null;
  targetDate?: string | null;
  status?: string;
  /** Default: after the last milestone. */
  position?: number;
}

export async function createMilestone(tx: TenantTransaction, values: NewMilestone): Promise<Milestone> {
  let position = values.position;
  if (position === undefined) {
    const [last] = await tx
      .select({ position: max(milestones.position) })
      .from(milestones)
      .where(eq(milestones.projectId, values.projectId));
    position = last?.position == null ? 0 : last.position + 1;
  }
  const [created] = await tx
    .insert(milestones)
    .values({ ...values, position })
    .returning();
  if (!created) throw new Error("milestone insert returned no row");
  return created;
}

export type MilestonePatch = Partial<
  Pick<Milestone, "name" | "description" | "targetDate" | "status" | "position">
>;

/** Applies `patch` when `expectedVersion` is current; `VersionConflictError` otherwise, null when there is none. */
export async function updateMilestone(
  tx: TenantTransaction,
  projectId: string,
  milestoneId: string,
  patch: MilestonePatch,
  expectedVersion: number,
): Promise<Milestone | null> {
  const [current] = await tx
    .select()
    .from(milestones)
    .where(and(eq(milestones.projectId, projectId), eq(milestones.id, milestoneId)))
    .for("update");
  if (!current) return null;
  if (current.version !== expectedVersion) {
    throw new VersionConflictError(await getMilestoneView(tx, projectId, milestoneId));
  }
  const changes = Object.fromEntries(
    Object.entries(patch).filter(([k, v]) => v !== undefined && v !== current[k as keyof Milestone]),
  );
  if (Object.keys(changes).length === 0) return current;
  const [updated] = await tx
    .update(milestones)
    .set({ ...changes, version: current.version + 1 })
    .where(eq(milestones.id, milestoneId))
    .returning();
  return updated ?? null;
}

// ---------------------------------------------------------------------------------------------------------
// Schedule (R-20)

export interface ScheduleFilter extends TaskAttributeFilter {
  milestoneIds?: readonly string[];
  /** With `milestoneIds`: also (or only) tasks without a milestone. */
  noMilestone?: boolean;
  assigneeIds?: readonly string[];
  unassigned?: boolean;
  repositoryIds?: readonly string[];
  platform?: boolean;
  /** Absent: every status but `cancelled`. */
  statuses?: readonly string[];
  offset?: number;
  limit?: number;
}

export interface ScheduleRow {
  id: string;
  title: string;
  externalId: string | null;
  status: string;
  milestoneId: string | null;
  startDate: string | null;
  dueDate: string | null;
  firstInProgressAt: Date | null;
  assignee: { id: string; name: string; image: string | null } | null;
  adapterType: string | null;
  repository: { id: string; externalId: string } | null;
  sourceUrl: string | null;
  /** Status `blocked`, or a blocking task not done or cancelled. */
  isBlocked: boolean;
  version: number;
}

/** When the task first entered `in_progress`, from its history (OQ-035). */
const firstInProgress = sql<Date | null>`(select min(v.created_at) from task_versions v
  where v.task_id = "tasks"."id" and v.status = 'in_progress')`;

/** Status `blocked`, or held by a blocking task that is not done or cancelled (as `is_blocked` on tasks). */
const isBlocked = sql<boolean>`("tasks"."status" = 'blocked' or exists (select 1 from task_dependencies d
  join tasks b on b.id = d.blocking_task_id
  where d.blocked_task_id = "tasks"."id" and b.status not in ('done', 'cancelled')))`;

function anyOf(parts: (SQL | undefined)[]): SQL {
  const present = parts.filter((p): p is SQL => p !== undefined);
  return present.length > 0 ? (or(...present) as SQL) : sql`false`;
}

function scheduleWhere(projectId: string, f: ScheduleFilter): SQL | undefined {
  const conditions: (SQL | undefined)[] = [eq(tasks.projectId, projectId), ...taskAttributeConditions(f)];
  conditions.push(
    f.statuses?.length ? inArray(tasks.status, [...f.statuses]) : sql`${tasks.status} <> 'cancelled'`,
  );
  if (f.milestoneIds || f.noMilestone) {
    conditions.push(
      anyOf([
        f.milestoneIds?.length ? inArray(tasks.milestoneId, [...f.milestoneIds]) : undefined,
        f.noMilestone ? isNull(tasks.milestoneId) : undefined,
      ]),
    );
  }
  if (f.assigneeIds || f.unassigned) {
    conditions.push(
      anyOf([
        f.assigneeIds?.length ? inArray(tasks.assigneeId, [...f.assigneeIds]) : undefined,
        f.unassigned ? isNull(tasks.assigneeId) : undefined,
      ]),
    );
  }
  if (f.repositoryIds || f.platform) {
    conditions.push(
      anyOf([
        f.repositoryIds?.length
          ? inArray(repositoryIntegrations.repositoryId, [...f.repositoryIds])
          : undefined,
        f.platform ? isNull(tasks.integrationId) : undefined,
      ]),
    );
  }
  return and(...conditions);
}

/**
 * A page of the project's tasks for the Gantt: grouped by milestone position (no milestone last), then by start
 * (own start date, else first move to in_progress), due date and title.
 */
export async function listSchedule(
  tx: TenantTransaction,
  projectId: string,
  filter: ScheduleFilter = {},
): Promise<{ items: ScheduleRow[]; total: number }> {
  const where = scheduleWhere(projectId, filter);
  const base = () =>
    tx
      .select({
        id: tasks.id,
        title: tasks.title,
        externalId: tasks.externalId,
        status: tasks.status,
        milestoneId: tasks.milestoneId,
        startDate: tasks.startDate,
        dueDate: tasks.dueDate,
        firstInProgressAt: firstInProgress.mapWith((v) => (v ? new Date(v) : null)),
        assignee: { id: users.id, name: users.name, image: users.image },
        adapterType: repositoryIntegrations.adapterType,
        repository: { id: repositories.id, externalId: repositories.externalId },
        sourceUrl: tasks.sourceUrl,
        isBlocked,
        version: tasks.version,
        milestonePosition: milestones.position,
      })
      .from(tasks)
      .leftJoin(users, eq(users.id, tasks.assigneeId))
      .leftJoin(milestones, eq(milestones.id, tasks.milestoneId))
      .leftJoin(repositoryIntegrations, eq(repositoryIntegrations.id, tasks.integrationId))
      .leftJoin(repositories, eq(repositories.id, repositoryIntegrations.repositoryId));
  const rows = await base()
    .where(where)
    .orderBy(
      sql`${milestones.position} asc nulls last`,
      sql`coalesce(${tasks.startDate}, (${firstInProgress})::date) asc nulls last`,
      sql`${tasks.dueDate} asc nulls last`,
      asc(tasks.title),
      asc(tasks.id),
    )
    .offset(filter.offset ?? 0)
    .limit(filter.limit ?? 100);
  const [counted] = await tx
    .select({ total: sql<number>`count(*)::int` })
    .from(tasks)
    .leftJoin(repositoryIntegrations, eq(repositoryIntegrations.id, tasks.integrationId))
    .where(where);
  const items = rows.map(({ milestonePosition: _p, ...r }) => r);
  return { items, total: counted?.total ?? 0 };
}

/** Dependency edges with either end among `taskIds`. */
export async function listDependencyEdges(
  tx: TenantTransaction,
  taskIds: readonly string[],
): Promise<{ blockingTaskId: string; blockedTaskId: string }[]> {
  if (taskIds.length === 0) return [];
  return tx
    .select({
      blockingTaskId: taskDependencies.blockingTaskId,
      blockedTaskId: taskDependencies.blockedTaskId,
    })
    .from(taskDependencies)
    .where(
      or(
        inArray(taskDependencies.blockingTaskId, [...taskIds]),
        inArray(taskDependencies.blockedTaskId, [...taskIds]),
      ),
    )
    .orderBy(asc(taskDependencies.blockingTaskId), asc(taskDependencies.blockedTaskId));
}

// ---------------------------------------------------------------------------------------------------------
// Progress (R-21)

export interface ProgressTaskRow {
  id: string;
  status: string;
  priority: string | null;
  /** An unfinished task blocks it (FR-5.4). */
  hasOpenBlocker: boolean;
}

const hasOpenBlocker = sql<boolean>`exists (select 1 from task_dependencies d
  join tasks b on b.id = d.blocking_task_id
  where d.blocked_task_id = "tasks"."id" and b.status not in ('done', 'cancelled'))`;

/** Every task of the project (or of one milestone) with what the progress rule and tiles read. */
export async function listProgressTasks(
  tx: TenantTransaction,
  projectId: string,
  milestoneId?: string,
): Promise<ProgressTaskRow[]> {
  return tx
    .select({ id: tasks.id, status: tasks.status, priority: tasks.priority, hasOpenBlocker })
    .from(tasks)
    .where(and(eq(tasks.projectId, projectId), milestoneId ? eq(tasks.milestoneId, milestoneId) : undefined))
    .orderBy(asc(tasks.id));
}

export interface BlockedTask {
  id: string;
  title: string;
  status: string;
  assignee: { id: string; name: string } | null;
  blockedBy: { id: string; title: string }[];
  since: Date;
}

/** Unfinished tasks that are `blocked` or held by an open blocker, longest-standing first. */
export async function listBlockedTasks(
  tx: TenantTransaction,
  projectId: string,
  options: { milestoneId?: string; limit?: number } = {},
): Promise<{ items: BlockedTask[]; total: number }> {
  const where = and(
    eq(tasks.projectId, projectId),
    options.milestoneId ? eq(tasks.milestoneId, options.milestoneId) : undefined,
    sql`${tasks.status} not in ('done', 'cancelled')`,
    or(eq(tasks.status, "blocked"), hasOpenBlocker),
  );
  const rows = await tx
    .select({
      id: tasks.id,
      title: tasks.title,
      status: tasks.status,
      assignee: { id: users.id, name: users.name },
      blockedBy: sql<{ id: string; title: string }[]>`coalesce((
        select json_agg(json_build_object('id', b.id, 'title', b.title) order by b.title)
        from task_dependencies d join tasks b on b.id = d.blocking_task_id
        where d.blocked_task_id = "tasks"."id" and b.status not in ('done', 'cancelled')), '[]'::json)`,
      since: tasks.updatedAt,
    })
    .from(tasks)
    .leftJoin(users, eq(users.id, tasks.assigneeId))
    .where(where)
    .orderBy(asc(tasks.updatedAt), asc(tasks.id))
    .limit(options.limit ?? 20);
  const [counted] = await tx.select({ total: sql<number>`count(*)::int` }).from(tasks).where(where);
  return { items: rows, total: counted?.total ?? 0 };
}

// ---------------------------------------------------------------------------------------------------------
// Delivery risks (T-088, OQ-014, OQ-097)

export interface RiskTaskRow {
  id: string;
  title: string;
  status: string;
  dueDate: string | null;
  milestoneId: string | null;
  /**
   * For a `blocked` task, when its current blocked stretch began: the first version of the latest run of versions
   * with status `blocked` (a task made blocked counts from its creation). Null otherwise.
   */
  blockedSince: Date | null;
}

export interface RiskMilestoneRow {
  id: string;
  name: string;
  targetDate: string | null;
  status: string;
}

export interface RiskApprovalRow {
  id: string;
  /** What it is about: a requirement or change request code and title, a milestone or design reference title. */
  title: string;
  approvalType: string;
  requestedAt: Date;
}

const blockedSince = sql<Date | null>`case when "tasks"."status" = 'blocked' then (
  select min(v.created_at) from task_versions v
  where v.task_id = "tasks"."id" and v.status = 'blocked'
    and v.version > coalesce((select max(w.version) from task_versions w
      where w.task_id = "tasks"."id" and w.status <> 'blocked'), 0)
) end`;

/** What the risk rules read (OQ-014): unfinished tasks, the milestones and the pending approvals of the project. */
export async function listRiskInputs(
  tx: TenantTransaction,
  projectId: string,
): Promise<{ tasks: RiskTaskRow[]; milestones: RiskMilestoneRow[]; approvals: RiskApprovalRow[] }> {
  const [taskRows, milestoneRows, approvalRows] = await Promise.all([
    tx
      .select({
        id: tasks.id,
        title: tasks.title,
        status: tasks.status,
        dueDate: tasks.dueDate,
        milestoneId: tasks.milestoneId,
        blockedSince,
      })
      .from(tasks)
      .where(and(eq(tasks.projectId, projectId), sql`${tasks.status} not in ('done', 'cancelled')`))
      .orderBy(asc(tasks.dueDate), asc(tasks.id)),
    tx
      .select({
        id: milestones.id,
        name: milestones.name,
        targetDate: milestones.targetDate,
        status: milestones.status,
      })
      .from(milestones)
      .where(eq(milestones.projectId, projectId))
      .orderBy(asc(milestones.position), asc(milestones.id)),
    tx
      .select({
        id: approvals.id,
        title: sql<string>`coalesce(
          (select concat_ws(' ', q.code, q.title) from requirements q where q.id = "approvals"."entity_id"),
          (select concat_ws(' ', c.code, c.title) from change_requests c where c.id = "approvals"."entity_id"),
          (select m.name from milestones m where m.id = "approvals"."entity_id"),
          (select d.title from design_references d where d.id = "approvals"."entity_id"), '')`,
        approvalType: approvals.approvalType,
        requestedAt: approvals.createdAt,
      })
      .from(approvals)
      .where(and(eq(approvals.projectId, projectId), eq(approvals.status, "pending")))
      .orderBy(asc(approvals.createdAt), asc(approvals.id)),
  ]);
  return {
    tasks: taskRows.map((t) => ({ ...t, blockedSince: t.blockedSince ? new Date(t.blockedSince) : null })),
    milestones: milestoneRows,
    approvals: approvalRows,
  };
}

/**
 * Tasks set to `done` per ISO week (Monday, UTC) for the `weeks` weeks ending with the current one, oldest first
 * (OQ-108). A week without any is 0.
 */
export async function weeklyDoneTrend(
  tx: TenantTransaction,
  projectId: string,
  options: { milestoneId?: string; weeks?: number; now?: Date } = {},
): Promise<{ week: string; done: number }[]> {
  const weeks = options.weeks ?? 12;
  const now = (options.now ?? new Date()).toISOString();
  const rows = await tx.execute(sql`
    with bounds as (select date_trunc('week', ${now}::timestamptz at time zone 'UTC') as this_week),
    series as (
      select (b.this_week - make_interval(weeks => g))::date as week
      from bounds b, generate_series(${weeks - 1}::int, 0, -1) g
    ),
    finished as (
      select date_trunc('week', v.created_at at time zone 'UTC')::date as week, count(*)::int as done
      from task_versions v join tasks t on t.id = v.task_id
      where t.project_id = ${projectId}
        ${options.milestoneId ? sql`and t.milestone_id = ${options.milestoneId}` : sql``}
        and v.status = 'done' and 'status' = any(v.changed_fields)
      group by 1
    )
    select to_char(s.week, 'YYYY-MM-DD') as week, coalesce(f.done, 0)::int as done
    from series s left join finished f on f.week = s.week
    order by s.week`);
  return (rows as unknown as { week: string; done: number }[]).map((r) => ({ week: r.week, done: r.done }));
}
