// Structured reports (T-087, FR-12.3, FR-12.4, FR-11.6; OQ-029, OQ-179 – OQ-182): the records a report is built
// from, read in the organization's tenant context, and the write of a `generated` document. Reads only: no LLM, no
// provider. Every list is bounded; each says how many there were in all.

import { REPORT_TYPES, type ReportType } from "@pip/contracts";
import {
  type AnyColumn,
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { createDocument, type Document, updateDocument } from "./documents.js";
import { REPORT_GENERATOR_NAME } from "./management.js";
import {
  approvals,
  changeRequests,
  designReferences,
  qaResults,
  requirements,
  requirementVersions,
} from "./schema/collaboration.js";
import { documents, technicalDecisions } from "./schema/documents.js";
import { commits, pullRequests, releaseCommits, releases } from "./schema/git.js";
import { milestones, tasks, taskVersions } from "./schema/tasks.js";
import { organizations, projects, repositories } from "./schema/tenancy.js";
import type { TenantTransaction } from "./tenant.js";

/** Most rows of one list in a report; the total is given beside it. */
export const REPORT_LIST_LIMIT = 50;

export interface ReportWindow {
  /** First instant of the period, inclusive. */
  from: Date;
  /** Instant after the period, exclusive. */
  to: Date;
}

export interface Bounded<T> {
  items: T[];
  total: number;
}

export interface ReportProject {
  id: string;
  name: string;
  description: string | null;
  status: string;
  startDate: string | null;
  targetDate: string | null;
}

/** Projects that get reports: every one that is not archived (OQ-182). */
export async function reportProjects(tx: TenantTransaction): Promise<ReportProject[]> {
  return tx
    .select({
      id: projects.id,
      name: projects.name,
      description: projects.description,
      status: projects.status,
      startDate: projects.startDate,
      targetDate: projects.targetDate,
    })
    .from(projects)
    .where(ne(projects.status, "archived"))
    .orderBy(asc(projects.name), asc(projects.id));
}

/** `settings.time_zone` of the organization, as stored; null when unset (OQ-180). */
export async function organizationTimeZone(tx: TenantTransaction, orgId: string): Promise<string | null> {
  const [row] = await tx
    .select({ timeZone: sql<string | null>`${organizations.settings} ->> 'time_zone'` })
    .from(organizations)
    .where(eq(organizations.id, orgId));
  return row?.timeZone ?? null;
}

/**
 * External ids of the project's documents made by `generator` (any version of it, `name/…`), deleted ones included:
 * a report a person deleted is not made again (OQ-181).
 */
export async function generatedDocumentKeys(
  tx: TenantTransaction,
  projectId: string,
  generatorName: string,
): Promise<Set<string>> {
  const rows = await tx
    .select({ externalId: documents.externalId })
    .from(documents)
    .where(
      and(
        eq(documents.projectId, projectId),
        eq(documents.origin, "generated"),
        isNull(documents.integrationId),
        sql`split_part(${documents.generator}, '/', 1) = ${generatorName}`,
        isNotNull(documents.externalId),
      ),
    );
  return new Set(rows.map((r) => r.externalId as string));
}

export interface GeneratedDocument {
  organizationId: string;
  projectId: string;
  /** Stable key, e.g. `report:daily_development_summary:2026-12-29` or `generated:project_overview`. */
  externalId: string;
  title: string;
  type: Document["type"];
  content: string;
  generator: string;
  metadata: Record<string, unknown>;
}

/**
 * Creates the `generated` document, or writes its next version when its title, content or metadata changed
 * (FR-11.4). A deleted one stays deleted. Visibility `project` (OQ-181).
 */
export async function writeGeneratedDocument(
  tx: TenantTransaction,
  doc: GeneratedDocument,
): Promise<"created" | "updated" | "unchanged"> {
  const [current] = await tx
    .select({ id: documents.id, version: documents.version, deletedAt: documents.deletedAt })
    .from(documents)
    .where(
      and(
        eq(documents.projectId, doc.projectId),
        isNull(documents.integrationId),
        eq(documents.externalId, doc.externalId),
      ),
    );
  if (!current) {
    await createDocument(tx, {
      organizationId: doc.organizationId,
      projectId: doc.projectId,
      externalId: doc.externalId,
      title: doc.title,
      type: doc.type,
      format: "markdown",
      content: doc.content,
      origin: "generated",
      visibility: "project",
      generator: doc.generator,
      metadata: doc.metadata,
    });
    return "created";
  }
  if (current.deletedAt) return "unchanged";
  const updated = await updateDocument(tx, current.id, {
    title: doc.title,
    type: doc.type,
    content: doc.content,
    generator: doc.generator,
    metadata: doc.metadata,
  });
  return updated && updated.version !== current.version ? "updated" : "unchanged";
}

// ---------------------------------------------------------------------------------------------------------
// The records

export interface ReportTask {
  id: string;
  externalId: string | null;
  title: string;
  status: string;
  priority: string | null;
  dueDate: string | null;
  milestoneId: string | null;
}

export interface ReportTaskChange {
  taskId: string;
  externalId: string | null;
  title: string;
  status: string;
  at: Date;
}

export interface ReportCommit {
  sha: string;
  message: string;
  authorName: string;
  committedAt: Date;
  repositoryUrl: string;
}

export interface ReportPullRequest {
  number: number;
  title: string;
  status: string;
  url: string;
  mergedAt: Date | null;
  createdAt: Date;
}

export interface ReportMilestone {
  id: string;
  name: string;
  status: string;
  targetDate: string | null;
  tasks: number;
  done: number;
}

export interface ReportRequirementVersion {
  code: string;
  title: string;
  version: number;
  status: string;
  approvalStatus: string;
  changeRequestCode: string | null;
  createdAt: Date;
}

export interface ReportChangeRequest {
  code: string;
  title: string;
  status: string;
  requirementCode: string | null;
  updatedAt: Date;
}

export interface ReportApproval {
  entityType: string;
  /** Code and title of what is to be approved, when the platform holds it. */
  subject: string;
  approvalType: string;
  entityVersion: number | null;
  createdAt: Date;
}

export interface ReportQaResult {
  title: string;
  testStatus: string;
  result: string | null;
  testedAt: Date | null;
  taskTitle: string | null;
  requirementCode: string | null;
  bugTaskTitle: string | null;
}

export interface ReportRelease {
  id: string;
  tag: string;
  name: string | null;
  publishedAt: Date | null;
  url: string | null;
  repositoryUrl: string;
  commits: Bounded<{ sha: string; message: string }>;
}

export interface ReportRepository {
  url: string;
  provider: string;
  defaultBranch: string;
  integrationStatus: string;
  lastSyncedAt: Date | null;
  commits: number;
  openPullRequests: number;
  latestCommitAt: Date | null;
}

export interface ReportDecision {
  title: string;
  decision: string;
  origin: string;
  sourcePath: string | null;
  updatedAt: Date;
}

export interface ReportFacts {
  window: ReportWindow;
  /** Local date the open-work figures are taken on (`YYYY-MM-DD`), for what is overdue. */
  asOf: string;
  taskStatusCounts: Record<string, number>;
  tasksCreated: number;
  blockedTasks: Bounded<ReportTask>;
  overdueTasks: Bounded<ReportTask>;
  statusChanges: Bounded<ReportTaskChange>;
  completedTasks: Bounded<ReportTaskChange>;
  commits: Bounded<ReportCommit>;
  mergedPullRequests: Bounded<ReportPullRequest>;
  openedPullRequests: Bounded<ReportPullRequest>;
  openPullRequests: number;
  milestones: ReportMilestone[];
  requirementStatusCounts: Record<string, number>;
  requirementVersions: Bounded<ReportRequirementVersion>;
  changeRequests: Bounded<ReportChangeRequest>;
  pendingApprovals: Bounded<ReportApproval>;
  qaResultCounts: Record<string, number>;
  qaTested: Bounded<ReportQaResult>;
  qaOpenFailures: Bounded<ReportQaResult>;
  releases: Bounded<ReportRelease>;
  repositories: ReportRepository[];
  decisions: Bounded<ReportDecision>;
}

const OPEN_TASK = sql`${tasks.status} not in ('done', 'cancelled')`;

function bounded<T>(items: T[], total: number): Bounded<T> {
  return { items, total };
}

async function totalOf(query: Promise<{ n: number }[]>): Promise<number> {
  const [row] = await query;
  return Number(row?.n ?? 0);
}

function within(column: AnyColumn, w: ReportWindow): SQL {
  return sql`(${column} >= ${w.from.toISOString()}::timestamptz and ${column} < ${w.to.toISOString()}::timestamptz)`;
}

// Outer columns named in a correlated subquery, qualified: drizzle renders a column of a single-table select
// unqualified, which inside the subquery would name the inner table's column.
const QA_BUG_TASK = sql.raw(`"qa_results"."bug_task_id"`);
const REPOSITORY_ID = sql.raw(`"repositories"."id"`);

/** Everything the reports of `projectId` are built from, for `window` and open work as of `asOf`. */
export async function projectReportFacts(
  tx: TenantTransaction,
  projectId: string,
  window: ReportWindow,
  asOf: string,
): Promise<ReportFacts> {
  const L = REPORT_LIST_LIMIT;
  const taskCols = {
    id: tasks.id,
    externalId: tasks.externalId,
    title: tasks.title,
    status: tasks.status,
    priority: tasks.priority,
    dueDate: tasks.dueDate,
    milestoneId: tasks.milestoneId,
  };
  const inProject = eq(tasks.projectId, projectId);

  const statusRows = await tx
    .select({ status: tasks.status, n: count() })
    .from(tasks)
    .where(inProject)
    .groupBy(tasks.status);
  const taskStatusCounts = Object.fromEntries(statusRows.map((r) => [r.status, Number(r.n)]));
  const tasksCreated = await totalOf(
    tx
      .select({ n: count() })
      .from(tasks)
      .where(and(inProject, within(tasks.createdAt, window))),
  );

  const blockedWhere = and(inProject, eq(tasks.status, "blocked"));
  const blockedTasks = bounded(
    await tx
      .select(taskCols)
      .from(tasks)
      .where(blockedWhere)
      .orderBy(asc(tasks.title), asc(tasks.id))
      .limit(L),
    await totalOf(tx.select({ n: count() }).from(tasks).where(blockedWhere)),
  );
  const overdueWhere = and(inProject, OPEN_TASK, lt(tasks.dueDate, asOf));
  const overdueTasks = bounded(
    await tx
      .select(taskCols)
      .from(tasks)
      .where(overdueWhere)
      .orderBy(asc(tasks.dueDate), asc(tasks.title))
      .limit(L),
    await totalOf(tx.select({ n: count() }).from(tasks).where(overdueWhere)),
  );

  // A status change is a task version after the first whose changed fields name `status` (FR-5.5).
  const changeWhere = (status?: string) =>
    and(
      eq(taskVersions.projectId, projectId),
      sql`${taskVersions.version} > 1 and 'status' = any(${taskVersions.changedFields})`,
      within(taskVersions.createdAt, window),
      status ? eq(taskVersions.status, status) : undefined,
    );
  const changes = async (status?: string) =>
    bounded(
      await tx
        .select({
          taskId: taskVersions.taskId,
          externalId: tasks.externalId,
          title: tasks.title,
          status: taskVersions.status,
          at: taskVersions.createdAt,
        })
        .from(taskVersions)
        .innerJoin(tasks, eq(tasks.id, taskVersions.taskId))
        .where(changeWhere(status))
        .orderBy(asc(taskVersions.createdAt), asc(taskVersions.id))
        .limit(L),
      await totalOf(tx.select({ n: count() }).from(taskVersions).where(changeWhere(status))),
    );
  const statusChanges = await changes();
  const completedTasks = await changes("done");

  const commitWhere = and(eq(commits.projectId, projectId), within(commits.committedAt, window));
  const commitRows = bounded(
    await tx
      .select({
        sha: commits.sha,
        message: commits.message,
        authorName: commits.authorName,
        committedAt: commits.committedAt,
        repositoryUrl: repositories.url,
      })
      .from(commits)
      .innerJoin(repositories, eq(repositories.id, commits.repositoryId))
      .where(commitWhere)
      .orderBy(desc(commits.committedAt), asc(commits.sha))
      .limit(L),
    await totalOf(tx.select({ n: count() }).from(commits).where(commitWhere)),
  );

  const prCols = {
    number: pullRequests.number,
    title: pullRequests.title,
    status: pullRequests.status,
    url: pullRequests.url,
    mergedAt: pullRequests.mergedAt,
    createdAt: pullRequests.createdAt,
  };
  const prs = async (where: ReturnType<typeof and>, order: Parameters<typeof asc>[0]) =>
    bounded(
      await tx
        .select(prCols)
        .from(pullRequests)
        .where(where)
        .orderBy(asc(order), asc(pullRequests.number))
        .limit(L),
      await totalOf(tx.select({ n: count() }).from(pullRequests).where(where)),
    );
  const inPrProject = eq(pullRequests.projectId, projectId);
  const mergedPullRequests = await prs(
    and(inPrProject, isNotNull(pullRequests.mergedAt), within(pullRequests.mergedAt, window)),
    pullRequests.mergedAt,
  );
  const openedPullRequests = await prs(
    and(inPrProject, within(pullRequests.createdAt, window)),
    pullRequests.createdAt,
  );
  const openPullRequests = await totalOf(
    tx
      .select({ n: count() })
      .from(pullRequests)
      .where(and(inPrProject, eq(pullRequests.status, "open"))),
  );

  const milestoneRows = await tx
    .select({
      id: milestones.id,
      name: milestones.name,
      status: milestones.status,
      targetDate: milestones.targetDate,
      tasks: sql<number>`count(${tasks.id})::int`,
      done: sql<number>`(count(${tasks.id}) filter (where ${tasks.status} = 'done'))::int`,
    })
    .from(milestones)
    .leftJoin(tasks, eq(tasks.milestoneId, milestones.id))
    .where(eq(milestones.projectId, projectId))
    .groupBy(milestones.id)
    .orderBy(asc(milestones.position), asc(milestones.targetDate), asc(milestones.name));

  const reqStatusRows = await tx
    .select({ status: requirements.status, n: count() })
    .from(requirements)
    .where(eq(requirements.projectId, projectId))
    .groupBy(requirements.status);
  const requirementStatusCounts = Object.fromEntries(reqStatusRows.map((r) => [r.status, Number(r.n)]));

  const rvWhere = and(
    eq(requirementVersions.projectId, projectId),
    within(requirementVersions.createdAt, window),
  );
  const requirementVersionRows = bounded(
    await tx
      .select({
        code: requirements.code,
        title: requirementVersions.title,
        version: requirementVersions.version,
        status: requirementVersions.status,
        approvalStatus: requirementVersions.approvalStatus,
        changeRequestCode: changeRequests.code,
        createdAt: requirementVersions.createdAt,
      })
      .from(requirementVersions)
      .innerJoin(requirements, eq(requirements.id, requirementVersions.requirementId))
      .leftJoin(changeRequests, eq(changeRequests.id, requirementVersions.changeRequestId))
      .where(rvWhere)
      .orderBy(asc(requirements.code), asc(requirementVersions.version))
      .limit(L),
    await totalOf(tx.select({ n: count() }).from(requirementVersions).where(rvWhere)),
  );

  const crWhere = and(eq(changeRequests.projectId, projectId), within(changeRequests.updatedAt, window));
  const changeRequestRows = bounded(
    await tx
      .select({
        code: changeRequests.code,
        title: changeRequests.title,
        status: changeRequests.status,
        requirementCode: requirements.code,
        updatedAt: changeRequests.updatedAt,
      })
      .from(changeRequests)
      .leftJoin(requirements, eq(requirements.id, changeRequests.requirementId))
      .where(crWhere)
      .orderBy(asc(changeRequests.code))
      .limit(L),
    await totalOf(tx.select({ n: count() }).from(changeRequests).where(crWhere)),
  );

  const apWhere = and(eq(approvals.projectId, projectId), eq(approvals.status, "pending"));
  const approvalRows = await tx
    .select({
      entityType: approvals.entityType,
      entityId: approvals.entityId,
      approvalType: approvals.approvalType,
      entityVersion: approvals.entityVersion,
      createdAt: approvals.createdAt,
    })
    .from(approvals)
    .where(apWhere)
    .orderBy(asc(approvals.createdAt), asc(approvals.id))
    .limit(L);
  const subjects = await approvalSubjects(tx, approvalRows);
  const pendingApprovals = bounded(
    approvalRows.map(({ entityId, ...a }) => ({
      ...a,
      subject: subjects.get(`${a.entityType}:${entityId}`) ?? `${a.entityType} ${entityId}`,
    })),
    await totalOf(tx.select({ n: count() }).from(approvals).where(apWhere)),
  );

  const qaCountRows = await tx
    .select({ key: sql<string>`coalesce(${qaResults.result}, ${qaResults.testStatus})`, n: count() })
    .from(qaResults)
    .where(eq(qaResults.projectId, projectId))
    .groupBy(sql`1`);
  const qaResultCounts = Object.fromEntries(qaCountRows.map((r) => [r.key, Number(r.n)]));
  const bug = sql`(select b.title from tasks b where b.id = ${QA_BUG_TASK})`;
  const qaCols = {
    title: qaResults.title,
    testStatus: qaResults.testStatus,
    result: qaResults.result,
    testedAt: qaResults.testedAt,
    taskTitle: tasks.title,
    requirementCode: requirements.code,
    bugTaskTitle: sql<string | null>`${bug}`,
  };
  const qa = async (where: ReturnType<typeof and>) =>
    bounded(
      await tx
        .select(qaCols)
        .from(qaResults)
        .leftJoin(tasks, eq(tasks.id, qaResults.taskId))
        .leftJoin(requirements, eq(requirements.id, qaResults.requirementId))
        .where(where)
        .orderBy(asc(qaResults.testedAt), asc(qaResults.title), asc(qaResults.id))
        .limit(L),
      await totalOf(tx.select({ n: count() }).from(qaResults).where(where)),
    );
  const inQaProject = eq(qaResults.projectId, projectId);
  const qaTested = await qa(
    and(inQaProject, isNotNull(qaResults.testedAt), within(qaResults.testedAt, window)),
  );
  // A failure stays open while the bug filed from it is (or no bug was filed).
  const qaOpenFailures = await qa(
    and(
      inQaProject,
      eq(qaResults.result, "failed"),
      sql`(${qaResults.bugTaskId} is null or exists (select 1 from tasks b
        where b.id = ${QA_BUG_TASK} and b.status not in ('done', 'cancelled')))`,
    ),
  );

  const releaseWhere = eq(releases.projectId, projectId);
  const releaseRows = await tx
    .select({
      id: releases.id,
      tag: releases.tag,
      name: releases.name,
      publishedAt: releases.publishedAt,
      url: releases.url,
      repositoryUrl: repositories.url,
    })
    .from(releases)
    .innerJoin(repositories, eq(repositories.id, releases.repositoryId))
    .where(releaseWhere)
    .orderBy(sql`${releases.publishedAt} desc nulls last`, desc(releases.createdAt), asc(releases.tag))
    .limit(20);
  const releaseList: ReportRelease[] = [];
  for (const r of releaseRows) {
    const where = eq(releaseCommits.releaseId, r.id);
    const items = await tx
      .select({ sha: releaseCommits.sha, message: sql<string>`coalesce(${commits.message}, '')` })
      .from(releaseCommits)
      .leftJoin(
        commits,
        and(eq(commits.repositoryId, releaseCommits.repositoryId), eq(commits.sha, releaseCommits.sha)),
      )
      .where(where)
      .orderBy(sql`${commits.committedAt} desc nulls last`, asc(releaseCommits.sha))
      .limit(L);
    const total = await totalOf(tx.select({ n: count() }).from(releaseCommits).where(where));
    releaseList.push({ ...r, commits: bounded(items, total) });
  }
  const releasesBounded = bounded(
    releaseList,
    await totalOf(tx.select({ n: count() }).from(releases).where(releaseWhere)),
  );

  const repositoryRows = await tx
    .select({
      url: repositories.url,
      provider: repositories.provider,
      defaultBranch: repositories.defaultBranch,
      integrationStatus: repositories.integrationStatus,
      lastSyncedAt: repositories.lastSyncedAt,
      commits: sql<number>`(select count(*)::int from commits c where c.repository_id = ${REPOSITORY_ID})`,
      openPullRequests: sql<number>`(select count(*)::int from pull_requests p
        where p.repository_id = ${REPOSITORY_ID} and p.status = 'open')`,
      latestCommitAt: sql<Date | null>`(select max(c.committed_at) from commits c
        where c.repository_id = ${REPOSITORY_ID})`.mapWith((v) => (v ? new Date(v) : null)),
    })
    .from(repositories)
    .where(and(eq(repositories.projectId, projectId), isNull(repositories.removedAt)))
    .orderBy(asc(repositories.url));

  // Current decisions only: one whose file a resync no longer found is superseded (OQ-131).
  const decisionWhere = and(
    eq(technicalDecisions.projectId, projectId),
    isNull(technicalDecisions.sourceRemovedAt),
  );
  const decisions = bounded(
    await tx
      .select({
        title: technicalDecisions.title,
        decision: technicalDecisions.decision,
        origin: technicalDecisions.origin,
        sourcePath: technicalDecisions.sourcePath,
        updatedAt: technicalDecisions.updatedAt,
      })
      .from(technicalDecisions)
      .where(decisionWhere)
      .orderBy(desc(technicalDecisions.updatedAt), asc(technicalDecisions.title))
      .limit(L),
    await totalOf(tx.select({ n: count() }).from(technicalDecisions).where(decisionWhere)),
  );

  return {
    window,
    asOf,
    taskStatusCounts,
    tasksCreated,
    blockedTasks,
    overdueTasks,
    statusChanges,
    completedTasks,
    commits: commitRows,
    mergedPullRequests,
    openedPullRequests,
    openPullRequests,
    milestones: milestoneRows.map((m) => ({ ...m, tasks: Number(m.tasks), done: Number(m.done) })),
    requirementStatusCounts,
    requirementVersions: requirementVersionRows,
    changeRequests: changeRequestRows,
    pendingApprovals,
    qaResultCounts,
    qaTested,
    qaOpenFailures,
    releases: releasesBounded,
    repositories: repositoryRows.map((r) => ({
      ...r,
      commits: Number(r.commits),
      openPullRequests: Number(r.openPullRequests),
    })),
    decisions,
  };
}

/** `entity_type:entity_id` → code and title of what each approval decides on. */
async function approvalSubjects(
  tx: TenantTransaction,
  rows: { entityType: string; entityId: string }[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = (type: string) => rows.filter((r) => r.entityType === type).map((r) => r.entityId);
  const reqIds = ids("requirement");
  if (reqIds.length > 0) {
    for (const r of await tx
      .select({ id: requirements.id, code: requirements.code, title: requirements.title })
      .from(requirements)
      .where(inArray(requirements.id, reqIds))) {
      out.set(`requirement:${r.id}`, `${r.code} ${r.title}`);
    }
  }
  const crIds = ids("change_request");
  if (crIds.length > 0) {
    for (const r of await tx
      .select({ id: changeRequests.id, code: changeRequests.code, title: changeRequests.title })
      .from(changeRequests)
      .where(inArray(changeRequests.id, crIds))) {
      out.set(`change_request:${r.id}`, `${r.code} ${r.title}`);
    }
  }
  const drIds = ids("design_reference");
  if (drIds.length > 0) {
    for (const r of await tx
      .select({ id: designReferences.id, title: designReferences.title })
      .from(designReferences)
      .where(inArray(designReferences.id, drIds))) {
      out.set(`design_reference:${r.id}`, r.title);
    }
  }
  return out;
}

/** One project the caller sees, and the document visibilities they read in it (OQ-194). */
export interface ReportScope {
  projectId: string;
  projectName: string;
  visibilities: readonly string[];
}

export interface ReportFilter {
  types?: readonly string[];
  /** Reports whose period ends on or after this date (`YYYY-MM-DD`). */
  from?: string;
  /** Reports whose period starts on or before this date. */
  to?: string;
  offset: number;
  limit: number;
}

export interface ReportEntry {
  id: string;
  title: string;
  reportType: ReportType;
  periodStart: string;
  periodEnd: string;
  timeZone: string;
  project: { id: string; name: string };
  updatedAt: Date;
}

/**
 * The FR-12.3 reports of the given projects (T-094, OQ-195, OQ-196): made by `pip-reports`, not deleted, with a
 * visibility the caller reads in their project; newest period first, then project name, then report type in
 * FR-12.3 order. The FR-11.6 living documents carry no `report_type` and are left out.
 */
export async function listReports(
  tx: TenantTransaction,
  scopes: readonly ReportScope[],
  filter: ReportFilter,
): Promise<{ items: ReportEntry[]; total: number }> {
  const readable = scopes.filter((s) => s.visibilities.length > 0);
  if (readable.length === 0) return { items: [], total: 0 };
  const reportType = sql`${documents.metadata} ->> 'report_type'`;
  const periodStart = sql`${documents.metadata} ->> 'period_start'`;
  const periodEnd = sql`${documents.metadata} ->> 'period_end'`;
  const types = filter.types?.length ? filter.types : REPORT_TYPES;
  const where = and(
    isNull(documents.deletedAt),
    eq(documents.origin, "generated"),
    isNull(documents.integrationId),
    sql`split_part(${documents.generator}, '/', 1) = ${REPORT_GENERATOR_NAME}`,
    inArray(reportType, [...types]),
    or(
      ...readable.map((s) =>
        and(eq(documents.projectId, s.projectId), inArray(documents.visibility, [...s.visibilities])),
      ),
    ),
    filter.from ? sql`${periodEnd} >= ${filter.from}` : undefined,
    filter.to ? sql`${periodStart} <= ${filter.to}` : undefined,
  );
  const typeOrder = sql`array_position(array[${sql.join(
    REPORT_TYPES.map((t) => sql`${t}`),
    sql`, `,
  )}]::text[], ${reportType})`;
  const rows = await tx
    .select({
      id: documents.id,
      title: documents.title,
      projectId: documents.projectId,
      projectName: projects.name,
      metadata: documents.metadata,
      updatedAt: documents.updatedAt,
    })
    .from(documents)
    .innerJoin(projects, eq(projects.id, documents.projectId))
    .where(where)
    .orderBy(
      desc(periodStart),
      asc(sql`lower(${projects.name})`),
      asc(projects.id),
      asc(typeOrder),
      asc(documents.id),
    )
    .offset(filter.offset)
    .limit(filter.limit);
  const [counted] = await tx.select({ total: count() }).from(documents).where(where);
  return {
    items: rows.map((r) => {
      const m = r.metadata as Record<string, string>;
      return {
        id: r.id,
        title: r.title,
        reportType: m.report_type as ReportType,
        periodStart: m.period_start as string,
        periodEnd: m.period_end as string,
        timeZone: m.time_zone ?? "UTC",
        project: { id: r.projectId, name: r.projectName },
        updatedAt: r.updatedAt,
      };
    }),
    total: counted?.total ?? 0,
  };
}
