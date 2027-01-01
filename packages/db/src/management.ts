// Management view reads (T-088, FR-6.6, S-14, R-27; OQ-190 – OQ-193, D-011). Every function runs in the
// organization's tenant context over projects the API has already checked the caller may read.
import { and, eq, inArray, sql } from "drizzle-orm";
import { tasks } from "./schema/tasks.js";
import { users } from "./schema/tenancy.js";
import type { TenantTransaction } from "./tenant.js";

/** Who makes report documents (`documents.generator` is `<name>/<format version>`, T-087). */
export const REPORT_GENERATOR_NAME = "pip-reports";
/** The report types the management view links: the daily development summary and the weekly summary (OQ-193). */
export const MANAGEMENT_REPORT_TYPES = {
  daily: "daily_development_summary",
  weekly: "weekly_project_summary",
} as const;

export interface ReportLink {
  id: string;
  title: string;
  /** `metadata.period_start`, `YYYY-MM-DD`. */
  date: string;
}

export interface ManagementProjectCounts {
  projectId: string;
  /** Change requests submitted and not yet decided. */
  changeRequestsWaiting: number;
  /** Change requests with an internal decision taken at or after `since`. */
  changeRequestsDecided: number;
  dailyReport: ReportLink | null;
  weeklyReport: ReportLink | null;
}

export interface AllocationRow {
  projectId: string;
  assignee: { id: string; name: string };
  /** Tasks neither done nor cancelled (D-011). */
  open: number;
}

/** Change request counts and the latest reports of each project (OQ-193). */
export async function managementProjectCounts(
  tx: TenantTransaction,
  projectIds: readonly string[],
  since: Date,
): Promise<ManagementProjectCounts[]> {
  if (projectIds.length === 0) return [];
  const rows = await tx.execute(sql`
    select p.id as project_id,
      (select count(*)::int from change_requests c
        where c.project_id = p.id and c.status = 'submitted') as waiting,
      (select count(*)::int from change_requests c
        where c.project_id = p.id and exists (select 1 from approvals a
          where a.entity_type = 'change_request' and a.entity_id = c.id and a.approval_type = 'internal'
            and a.status in ('approved', 'rejected') and a.decided_at >= ${since.toISOString()}::timestamptz)) as decided,
      (select jsonb_build_object('id', d.id, 'title', d.title, 'date', d.metadata ->> 'period_start')
        from documents d
        where d.project_id = p.id and d.deleted_at is null
          and split_part(d.generator, '/', 1) = ${REPORT_GENERATOR_NAME}
          and d.metadata ->> 'report_type' = ${MANAGEMENT_REPORT_TYPES.daily}
        order by d.metadata ->> 'period_start' desc, d.id limit 1) as daily,
      (select jsonb_build_object('id', d.id, 'title', d.title, 'date', d.metadata ->> 'period_start')
        from documents d
        where d.project_id = p.id and d.deleted_at is null
          and split_part(d.generator, '/', 1) = ${REPORT_GENERATOR_NAME}
          and d.metadata ->> 'report_type' = ${MANAGEMENT_REPORT_TYPES.weekly}
        order by d.metadata ->> 'period_start' desc, d.id limit 1) as weekly
    from projects p
    where p.id in (${sql.join(
      projectIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`);
  return (
    rows as unknown as {
      project_id: string;
      waiting: number;
      decided: number;
      daily: ReportLink | null;
      weekly: ReportLink | null;
    }[]
  ).map((r) => ({
    projectId: r.project_id,
    changeRequestsWaiting: r.waiting,
    changeRequestsDecided: r.decided,
    dailyReport: r.daily,
    weeklyReport: r.weekly,
  }));
}

/** Open-task count per assignee per project (D-011); tasks without an assignee are left out. */
export async function openTasksByAssignee(
  tx: TenantTransaction,
  projectIds: readonly string[],
): Promise<AllocationRow[]> {
  if (projectIds.length === 0) return [];
  const rows = await tx
    .select({
      projectId: tasks.projectId,
      assigneeId: users.id,
      assigneeName: users.name,
      open: sql<number>`count(*)::int`,
    })
    .from(tasks)
    .innerJoin(users, eq(users.id, tasks.assigneeId))
    .where(and(inArray(tasks.projectId, [...projectIds]), sql`${tasks.status} not in ('done', 'cancelled')`))
    .groupBy(tasks.projectId, users.id, users.name)
    .orderBy(users.name, users.id, tasks.projectId);
  return rows.map((r) => ({
    projectId: r.projectId,
    assignee: { id: r.assigneeId, name: r.assigneeName },
    open: r.open,
  }));
}
