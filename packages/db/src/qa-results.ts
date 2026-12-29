// QA results, the QA queue, bugs filed from failed results and regressions (T-084, FR-6.4, FR-2.8, AC-22; OQ-013,
// OQ-162 – OQ-165). A result is recorded against a task and/or a requirement; once completed it is final, and a
// retest is a new result. Filing a bug from a failed result creates a task `type = bug`, links it to the result's
// requirements and sets `bug_task_id`, once. A failed result is a regression when an earlier completed result on the
// same task (or requirement, for a result with no task) passed.
import { and, asc, count, desc, eq, inArray, notInArray, type SQL, sql } from "drizzle-orm";
import { VersionConflictError } from "./organizations.js";
import { qaResults, requirements, requirementTaskLinks } from "./schema/collaboration.js";
import { pullRequests, taskPullRequests } from "./schema/git.js";
import { tasks } from "./schema/tasks.js";
import { createTask, type Task } from "./tasks.js";
import { type TenantTransaction, withUser } from "./tenant.js";
import type { Database } from "./types.js";

export type QaResult = typeof qaResults.$inferSelect;
export type QaTestStatus = "planned" | "in_progress" | "completed";
export type QaOutcome = "passed" | "failed" | "blocked" | "skipped";

/** The task or requirement named does not exist in the result's project. */
export class QaResultLinkError extends Error {
  constructor(readonly field: "task_id" | "requirement_id") {
    super(`${field} is not in the project`);
    this.name = "QaResultLinkError";
  }
}

/**
 * A step that cannot be taken: editing a completed result (`already_completed`), filing a bug from a result that
 * did not fail (`not_failed`) or that has its bug already (`bug_filed`).
 */
export class QaResultStateError extends Error {
  constructor(readonly reason: "already_completed" | "not_failed" | "bug_filed") {
    super(reason);
    this.name = "QaResultStateError";
  }
}

/** The organization and project of a QA result, for a user who is an active member of its organization. */
export async function findQaResultScope(
  db: Database,
  userId: string,
  qaResultId: string,
): Promise<{ orgId: string; projectId: string } | null> {
  const rows = await withUser(db, userId, (tx) =>
    tx.execute(sql`select organization_id, project_id from app.find_qa_result_scope(${qaResultId})`),
  );
  const row = rows[0] as { organization_id: string; project_id: string } | undefined;
  return row ? { orgId: row.organization_id, projectId: row.project_id } : null;
}

// ---------------------------------------------------------------------------------------------------------
// Reads

export interface QaResultView {
  result: QaResult;
  tester: { id: string; name: string } | null;
  task: { id: string; title: string; status: string; externalId: string | null; type: string } | null;
  requirement: { id: string; code: string; title: string } | null;
  bug: { id: string; title: string; status: string } | null;
  /** A failed result after an earlier pass on the same task or requirement (OQ-165). */
  regression: boolean;
}

/** `q` failed after an earlier completed pass on its task, or on its requirement when it has no task (OQ-165). */
const isRegression = (q: string) =>
  sql.raw(`(${q}.result = 'failed' and exists (
    select 1 from qa_results p
    where p.id <> ${q}.id and p.result = 'passed' and p.tested_at < ${q}.tested_at
      and ((${q}.task_id is not null and p.task_id = ${q}.task_id)
        or (${q}.task_id is null and p.task_id is null and p.requirement_id = ${q}.requirement_id))))`);

const viewColumns = {
  result: qaResults,
  testerName: sql<string | null>`(select u.name from users u where u.id = "qa_results"."tester_id")`,
  taskTitle: sql<string | null>`(select t.title from tasks t where t.id = "qa_results"."task_id")`,
  taskStatus: sql<string | null>`(select t.status from tasks t where t.id = "qa_results"."task_id")`,
  taskExternalId: sql<string | null>`(select t.external_id from tasks t where t.id = "qa_results"."task_id")`,
  taskType: sql<string | null>`(select t.type from tasks t where t.id = "qa_results"."task_id")`,
  requirementCode: requirements.code,
  requirementTitle: requirements.title,
  bugTitle: sql<string | null>`(select b.title from tasks b where b.id = "qa_results"."bug_task_id")`,
  bugStatus: sql<string | null>`(select b.status from tasks b where b.id = "qa_results"."bug_task_id")`,
  regression: sql<boolean>`${isRegression('"qa_results"')}`,
};

type ViewRow = {
  result: QaResult;
  testerName: string | null;
  taskTitle: string | null;
  taskStatus: string | null;
  taskExternalId: string | null;
  taskType: string | null;
  requirementCode: string | null;
  requirementTitle: string | null;
  bugTitle: string | null;
  bugStatus: string | null;
  regression: boolean;
};

function toView(row: ViewRow): QaResultView {
  const r = row.result;
  return {
    result: r,
    tester: r.testerId && row.testerName ? { id: r.testerId, name: row.testerName } : null,
    task:
      r.taskId && row.taskTitle !== null
        ? {
            id: r.taskId,
            title: row.taskTitle,
            status: row.taskStatus ?? "",
            externalId: row.taskExternalId,
            type: row.taskType ?? "task",
          }
        : null,
    requirement:
      r.requirementId && row.requirementCode !== null
        ? { id: r.requirementId, code: row.requirementCode, title: row.requirementTitle ?? "" }
        : null,
    bug:
      r.bugTaskId && row.bugTitle !== null
        ? { id: r.bugTaskId, title: row.bugTitle, status: row.bugStatus ?? "" }
        : null,
    regression: Boolean(row.regression),
  };
}

function selectViews(tx: TenantTransaction) {
  return tx
    .select(viewColumns)
    .from(qaResults)
    .leftJoin(requirements, eq(requirements.id, qaResults.requirementId));
}

export interface QaResultFilter {
  taskId?: string;
  requirementId?: string;
  /** The result a bug was filed from. */
  bugTaskId?: string;
  results?: string[];
  /** Only regressions (OQ-165). */
  regression?: boolean;
  offset?: number;
  limit?: number;
}

/** The project's QA results, latest test first (planned ones by creation), filtered and paged, with the total. */
export async function listQaResults(
  tx: TenantTransaction,
  projectId: string,
  filter: QaResultFilter = {},
): Promise<{ items: QaResultView[]; total: number }> {
  const conditions: (SQL | undefined)[] = [eq(qaResults.projectId, projectId)];
  if (filter.taskId) conditions.push(eq(qaResults.taskId, filter.taskId));
  if (filter.requirementId) conditions.push(eq(qaResults.requirementId, filter.requirementId));
  if (filter.bugTaskId) conditions.push(eq(qaResults.bugTaskId, filter.bugTaskId));
  if (filter.results?.length) conditions.push(inArray(qaResults.result, filter.results));
  if (filter.regression) conditions.push(isRegression('"qa_results"'));
  const where = and(...conditions);
  const rows = await selectViews(tx)
    .where(where)
    .orderBy(
      sql`coalesce(${qaResults.testedAt}, ${qaResults.createdAt}) desc`,
      desc(qaResults.createdAt),
      asc(qaResults.id),
    )
    .offset(filter.offset ?? 0)
    .limit(filter.limit ?? 50);
  const [counted] = await tx.select({ total: count() }).from(qaResults).where(where);
  return { items: rows.map(toView), total: counted?.total ?? 0 };
}

export async function getQaResultView(
  tx: TenantTransaction,
  qaResultId: string,
): Promise<QaResultView | null> {
  const [row] = await selectViews(tx).where(eq(qaResults.id, qaResultId));
  return row ? toView(row) : null;
}

export interface QaQueueItem {
  task: { id: string; title: string; status: string; externalId: string | null; type: string };
  /** Criteria of the latest approved version, else of the latest version (OQ-162). */
  requirements: {
    id: string;
    code: string;
    title: string;
    acceptanceCriteria: string;
    criteriaVersion: number;
    criteriaApproved: boolean;
  }[];
  pullRequests: { id: string; number: number; title: string; url: string; status: string }[];
  /** The task's latest completed result. */
  latestResult: { id: string; result: string; testedAt: Date; regression: boolean } | null;
  /** Bugs filed from the task's results that are neither done nor cancelled. */
  openBugs: number;
}

// The task's latest completed result: `t` is the task's alias.
const latestCompleted = (column: string) =>
  sql.raw(`(select q.${column} from qa_results q
    where q.task_id = t.id and q.test_status = 'completed'
    order by q.tested_at desc, q.created_at desc, q.id limit 1)`);

/**
 * Tasks ready for testing (OQ-162): not cancelled, and `in_review` or with a merged pull request linked; a task
 * whose latest completed result passed is left out. Latest change first, paged, with the total.
 */
export async function listQaQueue(
  tx: TenantTransaction,
  projectId: string,
  page: { offset?: number; limit?: number } = {},
): Promise<{ items: QaQueueItem[]; total: number }> {
  const where = sql`t.project_id = ${projectId} and t.status <> 'cancelled'
    and (t.status = 'in_review' or exists (
      select 1 from task_pull_requests l join pull_requests pr on pr.id = l.pull_request_id
      where l.task_id = t.id and not l.suppressed and pr.status = 'merged'))
    and coalesce(${latestCompleted("result")}, '') <> 'passed'`;
  const rows = (await tx.execute(sql`
    select t.id, t.title, t.status, t.external_id, t.type,
      ${latestCompleted("id")} as latest_id
    from tasks t where ${where}
    order by t.updated_at desc, t.id
    offset ${page.offset ?? 0} limit ${page.limit ?? 50}`)) as unknown as {
    id: string;
    title: string;
    status: string;
    external_id: string | null;
    type: string;
    latest_id: string | null;
  }[];
  const [counted] = (await tx.execute(
    sql`select count(*)::int as total from tasks t where ${where}`,
  )) as unknown as { total: number }[];
  const total = counted?.total ?? 0;
  if (rows.length === 0) return { items: [], total };

  const taskIds = rows.map((r) => r.id);
  const linked = await tx
    .select({
      taskId: requirementTaskLinks.taskId,
      id: requirements.id,
      code: requirements.code,
      title: requirements.title,
      acceptanceCriteria: requirements.acceptanceCriteria,
      version: requirements.version,
      approvedVersion: sql<number | null>`(select v.version from requirement_versions v
        where v.requirement_id = ${requirements.id} and v.approval_status = 'approved'
        order by v.version desc limit 1)`,
      approvedCriteria: sql<string | null>`(select v.acceptance_criteria from requirement_versions v
        where v.requirement_id = ${requirements.id} and v.approval_status = 'approved'
        order by v.version desc limit 1)`,
    })
    .from(requirementTaskLinks)
    .innerJoin(requirements, eq(requirements.id, requirementTaskLinks.requirementId))
    .where(inArray(requirementTaskLinks.taskId, taskIds))
    .orderBy(asc(requirements.code));
  const prs = await tx
    .select({
      taskId: taskPullRequests.taskId,
      id: pullRequests.id,
      number: pullRequests.number,
      title: pullRequests.title,
      url: pullRequests.url,
      status: pullRequests.status,
    })
    .from(taskPullRequests)
    .innerJoin(pullRequests, eq(pullRequests.id, taskPullRequests.pullRequestId))
    .where(and(inArray(taskPullRequests.taskId, taskIds), eq(taskPullRequests.suppressed, false)))
    .orderBy(desc(pullRequests.number));
  const latestIds = rows.flatMap((r) => (r.latest_id ? [r.latest_id] : []));
  const latest = latestIds.length
    ? await tx
        .select({
          id: qaResults.id,
          result: qaResults.result,
          testedAt: qaResults.testedAt,
          regression: sql<boolean>`${isRegression('"qa_results"')}`,
        })
        .from(qaResults)
        .where(inArray(qaResults.id, latestIds))
    : [];
  const bugs = await tx
    .select({ taskId: qaResults.taskId, open: count() })
    .from(qaResults)
    .innerJoin(tasks, eq(tasks.id, qaResults.bugTaskId))
    .where(and(inArray(qaResults.taskId, taskIds), notInArray(tasks.status, ["done", "cancelled"])))
    .groupBy(qaResults.taskId);

  return {
    total,
    items: rows.map((r) => {
      const last = latest.find((l) => l.id === r.latest_id);
      return {
        task: { id: r.id, title: r.title, status: r.status, externalId: r.external_id, type: r.type },
        requirements: linked
          .filter((l) => l.taskId === r.id)
          .map((l) => ({
            id: l.id,
            code: l.code,
            title: l.title,
            acceptanceCriteria:
              l.approvedVersion !== null ? (l.approvedCriteria ?? "") : l.acceptanceCriteria,
            criteriaVersion: l.approvedVersion ?? l.version,
            criteriaApproved: l.approvedVersion !== null,
          })),
        pullRequests: prs
          .filter((p) => p.taskId === r.id)
          .map(({ id, number, title, url, status }) => ({ id, number, title, url, status })),
        latestResult:
          last?.result && last.testedAt
            ? {
                id: last.id,
                result: last.result,
                testedAt: last.testedAt,
                regression: Boolean(last.regression),
              }
            : null,
        openBugs: bugs.find((b) => b.taskId === r.id)?.open ?? 0,
      };
    }),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Writes

async function checkLinks(
  tx: TenantTransaction,
  projectId: string,
  links: { taskId?: string | null; requirementId?: string | null },
): Promise<void> {
  if (links.taskId) {
    const [t] = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.id, links.taskId), eq(tasks.projectId, projectId)));
    if (!t) throw new QaResultLinkError("task_id");
  }
  if (links.requirementId) {
    const [r] = await tx
      .select({ id: requirements.id })
      .from(requirements)
      .where(and(eq(requirements.id, links.requirementId), eq(requirements.projectId, projectId)));
    if (!r) throw new QaResultLinkError("requirement_id");
  }
}

export interface NewQaResult {
  organizationId: string;
  projectId: string;
  title: string;
  taskId: string | null;
  requirementId: string | null;
  testStatus: QaTestStatus;
  /** Set exactly when `testStatus` is `completed`. */
  result: QaOutcome | null;
  notes: string;
}

/** Records a result; the tester is the acting user, a completed one is tested now. Throws `QaResultLinkError`. */
export async function createQaResult(tx: TenantTransaction, input: NewQaResult): Promise<QaResult> {
  await checkLinks(tx, input.projectId, input);
  const completed = input.testStatus === "completed";
  const [row] = await tx
    .insert(qaResults)
    .values({
      ...input,
      result: completed ? input.result : null,
      testedAt: completed ? new Date() : null,
      version: 1,
    })
    .returning();
  if (!row) throw new Error("qa result insert returned no row");
  return row;
}

async function lockResult(tx: TenantTransaction, id: string): Promise<QaResult | null> {
  const [row] = await tx.select().from(qaResults).where(eq(qaResults.id, id)).for("update");
  return row ?? null;
}

export interface QaResultPatch {
  title?: string;
  notes?: string;
  testStatus?: QaTestStatus;
  result?: QaOutcome | null;
}

/**
 * Applies `patch` to a result that is not completed yet and counts the next version; completing it sets the
 * tester to the acting user and the test time to now. Null when there is no such result; a completed one throws
 * `already_completed`, a stale `expectedVersion` `VersionConflictError`. A patch that changes nothing writes
 * nothing.
 */
export async function updateQaResult(
  tx: TenantTransaction,
  id: string,
  patch: QaResultPatch,
  options: { expectedVersion?: number } = {},
): Promise<QaResult | null> {
  const current = await lockResult(tx, id);
  if (!current) return null;
  if (options.expectedVersion !== undefined && options.expectedVersion !== current.version) {
    throw new VersionConflictError(current);
  }
  if (current.testStatus === "completed") throw new QaResultStateError("already_completed");
  const fields = ["title", "notes", "testStatus", "result"] as const;
  const changed = fields.filter((f) => patch[f] !== undefined && patch[f] !== current[f]);
  if (changed.length === 0) return current;
  const completing = (patch.testStatus ?? current.testStatus) === "completed";
  const [updated] = await tx
    .update(qaResults)
    .set({
      ...Object.fromEntries(changed.map((f) => [f, patch[f]])),
      result: completing ? (patch.result ?? current.result) : null,
      ...(completing ? { testedAt: new Date(), testerId: sql`app.current_user_id()` } : {}),
      version: current.version + 1,
    })
    .where(eq(qaResults.id, id))
    .returning();
  return updated ?? null;
}

/**
 * Files a bug from a failed result (OQ-163): a task `type = bug`, status `todo`, linked to the result's requirement
 * and to the tested task's requirements, and set as the result's `bug_task_id`. Null when there is no such result;
 * `not_failed` when it did not fail, `bug_filed` when it has its bug already.
 */
export async function fileQaBug(
  tx: TenantTransaction,
  id: string,
  input: { title: string | null; description: string | null },
): Promise<{ result: QaResult; bug: Task } | null> {
  const current = await lockResult(tx, id);
  if (!current) return null;
  if (current.result !== "failed") throw new QaResultStateError("not_failed");
  if (current.bugTaskId) throw new QaResultStateError("bug_filed");
  const description =
    input.description ??
    [`Found by the failed QA result "${current.title}".`, current.notes].filter(Boolean).join("\n\n");
  const bug = await createTask(tx, {
    organizationId: current.organizationId,
    projectId: current.projectId,
    title: input.title ?? current.title,
    description,
    type: "bug",
    status: "todo",
  });
  const requirementIds = new Set<string>();
  if (current.requirementId) requirementIds.add(current.requirementId);
  if (current.taskId) {
    const links = await tx
      .select({ requirementId: requirementTaskLinks.requirementId })
      .from(requirementTaskLinks)
      .where(eq(requirementTaskLinks.taskId, current.taskId));
    for (const l of links) requirementIds.add(l.requirementId);
  }
  if (requirementIds.size > 0) {
    await tx
      .insert(requirementTaskLinks)
      .values(
        [...requirementIds].map((requirementId) => ({
          organizationId: current.organizationId,
          projectId: current.projectId,
          requirementId,
          taskId: bug.id,
        })),
      )
      .onConflictDoNothing();
  }
  const [updated] = await tx
    .update(qaResults)
    .set({ bugTaskId: bug.id, version: current.version + 1 })
    .where(eq(qaResults.id, id))
    .returning();
  if (!updated) throw new Error("qa result update returned no row");
  return { result: updated, bug };
}
