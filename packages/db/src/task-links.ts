// Task ↔ Git links (T-043, FR-4.6, FR-4.7, BR-017, OQ-101, OQ-145) and what a task's delivery state is derived
// from (T-044, FR-4.9, OQ-103). One link row per task and item in `task_commits`, `task_pull_requests` or
// `task_branches`; the precedence of sources is the domain's (`mergeTaskLinks`), these functions only read and
// write rows. A task id pattern is kept on its integration (`configuration.task_id_pattern`), written by the sync
// that read `.project-sync.yaml`.
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  branches,
  commits,
  pullRequests,
  releaseCommits,
  releases,
  taskBranches,
  taskCommits,
  taskPullRequests,
} from "./schema/git.js";
import { tasks } from "./schema/tasks.js";
import { repositories, repositoryIntegrations } from "./schema/tenancy.js";
import type { TenantTransaction } from "./tenant.js";

export const GIT_ITEM_KINDS = ["commit", "pull_request", "branch"] as const;
export type GitItemKind = (typeof GIT_ITEM_KINDS)[number];

/** A link row as stored; `source` is one of `GIT_LINK_SOURCES`. */
export interface StoredTaskLink {
  taskId: string;
  source: string;
  suppressed: boolean;
}

/** The row scope of a git item or task. */
export interface ProjectRow {
  id: string;
  projectId: string;
  organizationId: string;
}

const LINKS = {
  commit: { table: taskCommits, item: taskCommits.commitId },
  pull_request: { table: taskPullRequests, item: taskPullRequests.pullRequestId },
  branch: { table: taskBranches, item: taskBranches.branchId },
} as const;

/** The task id pattern of each integration of the project that has one (OQ-101). */
export async function projectTaskIdPatterns(
  tx: TenantTransaction,
  projectId: string,
): Promise<{ integrationId: string; pattern: string }[]> {
  const pattern = sql<string>`${repositoryIntegrations.configuration}->>'task_id_pattern'`;
  const rows = await tx
    .select({ integrationId: repositoryIntegrations.id, pattern })
    .from(repositoryIntegrations)
    .where(and(eq(repositoryIntegrations.projectId, projectId), isNotNull(pattern)))
    .orderBy(repositoryIntegrations.createdAt, repositoryIntegrations.id);
  return rows;
}

/** Keeps the integration's task id pattern (`tasks.mapping.id_pattern`); null removes it. */
export async function setTaskIdPattern(
  tx: TenantTransaction,
  integrationId: string,
  pattern: string | null,
): Promise<void> {
  const value =
    pattern === null
      ? sql`${repositoryIntegrations.configuration} - 'task_id_pattern'`
      : sql`${repositoryIntegrations.configuration} || jsonb_build_object('task_id_pattern', ${pattern}::text)`;
  await tx
    .update(repositoryIntegrations)
    .set({ configuration: value })
    .where(
      and(
        eq(repositoryIntegrations.id, integrationId),
        sql`${repositoryIntegrations.configuration}->>'task_id_pattern' is distinct from ${pattern}::text`,
      ),
    );
}

/**
 * Keeps which tracker the integration's tasks come from (`linear`, `jira`; T-124), so an incremental sync whose
 * head did not move still reads it; null removes it.
 */
export async function setTaskSource(
  tx: TenantTransaction,
  integrationId: string,
  source: string | null,
): Promise<void> {
  const value =
    source === null
      ? sql`${repositoryIntegrations.configuration} - 'task_source'`
      : sql`${repositoryIntegrations.configuration} || jsonb_build_object('task_source', ${source}::text)`;
  await tx
    .update(repositoryIntegrations)
    .set({ configuration: value })
    .where(
      and(
        eq(repositoryIntegrations.id, integrationId),
        sql`${repositoryIntegrations.configuration}->>'task_source' is distinct from ${source}::text`,
      ),
    );
}

/** Tasks of the project by integration and external id; the key is `integrationId + "\n" + externalId`. */
export async function resolveTaskRefs(
  tx: TenantTransaction,
  projectId: string,
  refs: readonly { integrationId: string; externalId: string }[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (refs.length === 0) return out;
  const rows = await tx
    .select({ id: tasks.id, integrationId: tasks.integrationId, externalId: tasks.externalId })
    .from(tasks)
    .where(
      and(
        eq(tasks.projectId, projectId),
        inArray(
          tasks.externalId,
          refs.map((r) => r.externalId),
        ),
        inArray(
          tasks.integrationId,
          refs.map((r) => r.integrationId),
        ),
      ),
    );
  for (const row of rows) out.set(`${row.integrationId}\n${row.externalId}`, row.id);
  return out;
}

/** The texts a git item's links are found in, and its row scope; null when the project has no such item. */
export async function gitItemTexts(
  tx: TenantTransaction,
  kind: GitItemKind,
  itemId: string,
): Promise<
  | (ProjectRow & {
      repositoryId: string;
      texts: { source: "branch" | "description" | "message"; text: string }[];
    })
  | null
> {
  if (kind === "commit") {
    const [row] = await tx.select().from(commits).where(eq(commits.id, itemId));
    if (!row) return null;
    return { ...row, texts: [{ source: "message", text: row.message }] };
  }
  if (kind === "pull_request") {
    const [row] = await tx.select().from(pullRequests).where(eq(pullRequests.id, itemId));
    if (!row) return null;
    return {
      ...row,
      texts: [
        { source: "branch", text: row.headBranch },
        { source: "description", text: row.title },
        { source: "description", text: row.body },
      ],
    };
  }
  const [row] = await tx.select().from(branches).where(eq(branches.id, itemId));
  if (!row) return null;
  return { ...row, texts: [{ source: "branch", text: row.name }] };
}

/** The item of the repository named by its sha, number or name; null when unknown. */
export async function findGitItem(
  tx: TenantTransaction,
  kind: GitItemKind,
  repositoryId: string,
  ref: string,
): Promise<ProjectRow | null> {
  if (kind === "commit") {
    const [row] = await tx
      .select({ id: commits.id, projectId: commits.projectId, organizationId: commits.organizationId })
      .from(commits)
      .where(and(eq(commits.repositoryId, repositoryId), eq(commits.sha, ref.toLowerCase())));
    return row ?? null;
  }
  if (kind === "pull_request") {
    if (!/^[1-9]\d{0,9}$/.test(ref)) return null;
    const [row] = await tx
      .select({
        id: pullRequests.id,
        projectId: pullRequests.projectId,
        organizationId: pullRequests.organizationId,
      })
      .from(pullRequests)
      .where(and(eq(pullRequests.repositoryId, repositoryId), eq(pullRequests.number, Number(ref))));
    return row ?? null;
  }
  const [row] = await tx
    .select({ id: branches.id, projectId: branches.projectId, organizationId: branches.organizationId })
    .from(branches)
    .where(and(eq(branches.repositoryId, repositoryId), eq(branches.name, ref)));
  return row ?? null;
}

/** The item's link rows, suppressions included. */
export async function itemTaskLinks(
  tx: TenantTransaction,
  kind: GitItemKind,
  itemId: string,
): Promise<StoredTaskLink[]> {
  const { table, item } = LINKS[kind];
  return tx
    .select({ taskId: table.taskId, source: table.source, suppressed: table.suppressed })
    .from(table)
    .where(eq(item, itemId));
}

/**
 * Makes `links` the item's link rows: rows of other tasks are deleted, the rest inserted or brought to the given
 * source and suppression. Returns the tasks whose link changed.
 */
export async function writeItemTaskLinks(
  tx: TenantTransaction,
  kind: GitItemKind,
  item: ProjectRow,
  links: readonly StoredTaskLink[],
): Promise<string[]> {
  const { table, item: itemColumn } = LINKS[kind];
  const before = await itemTaskLinks(tx, kind, item.id);
  const wanted = new Map(links.map((l) => [l.taskId, l]));
  const changed: string[] = [];

  const gone = before.filter((l) => !wanted.has(l.taskId)).map((l) => l.taskId);
  if (gone.length > 0) {
    await tx.delete(table).where(and(eq(itemColumn, item.id), inArray(table.taskId, gone)));
    changed.push(...gone);
  }
  for (const link of wanted.values()) {
    const current = before.find((l) => l.taskId === link.taskId);
    if (current && current.source === link.source && current.suppressed === link.suppressed) continue;
    await setLinkRow(tx, kind, item, link);
    changed.push(link.taskId);
  }
  return changed;
}

async function setLinkRow(tx: TenantTransaction, kind: GitItemKind, item: ProjectRow, link: StoredTaskLink) {
  const base = {
    organizationId: item.organizationId,
    projectId: item.projectId,
    taskId: link.taskId,
    source: link.source,
    suppressed: link.suppressed,
  };
  const set = { source: link.source, suppressed: link.suppressed, updatedAt: new Date() };
  if (kind === "commit") {
    await tx
      .insert(taskCommits)
      .values({ ...base, commitId: item.id })
      .onConflictDoUpdate({ target: [taskCommits.taskId, taskCommits.commitId], set });
  } else if (kind === "pull_request") {
    await tx
      .insert(taskPullRequests)
      .values({ ...base, pullRequestId: item.id })
      .onConflictDoUpdate({ target: [taskPullRequests.taskId, taskPullRequests.pullRequestId], set });
  } else {
    await tx
      .insert(taskBranches)
      .values({ ...base, branchId: item.id })
      .onConflictDoUpdate({ target: [taskBranches.taskId, taskBranches.branchId], set });
  }
}

/**
 * A link set by hand (FR-4.7): `suppressed` false links the task to the item as `manual`; true removes the link
 * and keeps a manual suppression, so naming conventions never re-link them (OQ-101). False when nothing changed.
 */
export async function setManualTaskLink(
  tx: TenantTransaction,
  kind: GitItemKind,
  taskId: string,
  item: ProjectRow,
  suppressed: boolean,
): Promise<boolean> {
  const links = await itemTaskLinks(tx, kind, item.id);
  const current = links.find((l) => l.taskId === taskId);
  if (current?.source === "manual" && current.suppressed === suppressed) return false;
  await setLinkRow(tx, kind, item, { taskId, source: "manual", suppressed });
  return true;
}

/** Items of the project whose texts contain `needle` (case-sensitive); the caller checks whole-token matches. */
export async function gitItemsMentioning(
  tx: TenantTransaction,
  projectId: string,
  needle: string,
): Promise<{ kind: GitItemKind; id: string }[]> {
  const has = (column: unknown) => sql`strpos(${column}, ${needle}) > 0`;
  const [commitRows, pullRows, branchRows] = await Promise.all([
    tx
      .select({ id: commits.id })
      .from(commits)
      .where(and(eq(commits.projectId, projectId), has(commits.message))),
    tx
      .select({ id: pullRequests.id })
      .from(pullRequests)
      .where(
        and(
          eq(pullRequests.projectId, projectId),
          sql`(${has(pullRequests.title)} or ${has(pullRequests.body)} or ${has(pullRequests.headBranch)})`,
        ),
      ),
    tx
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.projectId, projectId), has(branches.name))),
  ]);
  return [
    ...commitRows.map((r) => ({ kind: "commit" as const, id: r.id })),
    ...pullRows.map((r) => ({ kind: "pull_request" as const, id: r.id })),
    ...branchRows.map((r) => ({ kind: "branch" as const, id: r.id })),
  ];
}

/** One linked item of a task, as the task's links list shows it. */
export interface TaskGitLink {
  kind: GitItemKind;
  id: string;
  repositoryId: string;
  source: string;
  /** Sha, `#number` or branch name. */
  ref: string;
  title: string;
  url: string | null;
  /** Pull request status; a branch's `merged` / `deleted` / `active`; null for a commit. */
  status: string | null;
  at: Date;
}

/** The task's links, suppressions left out, newest first. */
export async function listTaskGitLinks(tx: TenantTransaction, taskId: string): Promise<TaskGitLink[]> {
  const active = (t: typeof taskCommits | typeof taskPullRequests | typeof taskBranches) =>
    and(eq(t.taskId, taskId), eq(t.suppressed, false));
  const [commitRows, pullRows, branchRows] = await Promise.all([
    tx
      .select({ link: taskCommits.source, row: commits })
      .from(taskCommits)
      .innerJoin(commits, eq(commits.id, taskCommits.commitId))
      .where(active(taskCommits)),
    tx
      .select({ link: taskPullRequests.source, row: pullRequests })
      .from(taskPullRequests)
      .innerJoin(pullRequests, eq(pullRequests.id, taskPullRequests.pullRequestId))
      .where(active(taskPullRequests)),
    tx
      .select({ link: taskBranches.source, row: branches })
      .from(taskBranches)
      .innerJoin(branches, eq(branches.id, taskBranches.branchId))
      .where(active(taskBranches)),
  ]);
  const out: TaskGitLink[] = [
    ...commitRows.map(({ link, row }) => ({
      kind: "commit" as const,
      id: row.id,
      repositoryId: row.repositoryId,
      source: link,
      ref: row.sha,
      title: row.message.split("\n", 1)[0] ?? "",
      url: row.url,
      status: null,
      at: row.committedAt,
    })),
    ...pullRows.map(({ link, row }) => ({
      kind: "pull_request" as const,
      id: row.id,
      repositoryId: row.repositoryId,
      source: link,
      ref: `#${row.number}`,
      title: row.title,
      url: row.url,
      status: row.status,
      at: row.updatedAt,
    })),
    ...branchRows.map(({ link, row }) => ({
      kind: "branch" as const,
      id: row.id,
      repositoryId: row.repositoryId,
      source: link,
      ref: row.name,
      title: row.name,
      url: null,
      status: row.mergedIntoDefault ? "merged" : row.deletedAt ? "deleted" : "active",
      at: row.updatedAt,
    })),
  ];
  return out.sort((a, b) => b.at.getTime() - a.at.getTime() || a.id.localeCompare(b.id));
}

/** What a task's delivery state is derived from (OQ-103), across the repositories of its links. */
export interface TaskDeliveryInputs {
  branches: { name: string; headSha: string | null; mergedIntoDefault: boolean; isDefault: boolean }[];
  pullRequests: {
    number: number;
    state: "open" | "closed" | "merged";
    intoDefault: boolean;
    mergeCommitSha: string | null;
  }[];
  /** Releases that contain one of the task's merge commits, with those shas. */
  releases: { tag: string; publishedAt: Date | null; commitShas: string[] }[];
}

/**
 * The linked branches and pull requests of the task, with whether each targets its own repository's default
 * branch, and the releases that contain their merge commits. A branch deleted without being merged is left out:
 * its work was abandoned.
 */
export async function taskDeliveryInputs(tx: TenantTransaction, taskId: string): Promise<TaskDeliveryInputs> {
  const branchRows = await tx
    .select({
      name: branches.name,
      headSha: branches.headSha,
      mergedIntoDefault: branches.mergedIntoDefault,
      deletedAt: branches.deletedAt,
      repositoryId: branches.repositoryId,
      isDefault: sql<boolean>`${branches.name} = ${repositories.defaultBranch}`,
    })
    .from(taskBranches)
    .innerJoin(branches, eq(branches.id, taskBranches.branchId))
    .innerJoin(repositories, eq(repositories.id, branches.repositoryId))
    .where(and(eq(taskBranches.taskId, taskId), eq(taskBranches.suppressed, false)));
  const pullRows = await tx
    .select({
      number: pullRequests.number,
      status: pullRequests.status,
      intoDefault: sql<boolean>`${pullRequests.baseBranch} = ${repositories.defaultBranch}`,
      mergeCommitSha: pullRequests.mergeCommitSha,
      repositoryId: pullRequests.repositoryId,
    })
    .from(taskPullRequests)
    .innerJoin(pullRequests, eq(pullRequests.id, taskPullRequests.pullRequestId))
    .innerJoin(repositories, eq(repositories.id, pullRequests.repositoryId))
    .where(and(eq(taskPullRequests.taskId, taskId), eq(taskPullRequests.suppressed, false)));

  const linkedBranches = branchRows
    .filter((b) => b.mergedIntoDefault || b.deletedAt === null)
    .map(({ deletedAt: _, ...b }) => b);
  const merges = [
    ...pullRows
      .filter((p) => p.status === "merged" && p.intoDefault && p.mergeCommitSha !== null)
      .map((p) => ({ repositoryId: p.repositoryId, sha: p.mergeCommitSha as string })),
    ...linkedBranches
      .filter((b) => b.mergedIntoDefault && b.headSha !== null)
      .map((b) => ({ repositoryId: b.repositoryId, sha: b.headSha as string })),
  ];
  const wanted = new Set(merges.map((m) => `${m.repositoryId}\n${m.sha}`));

  const releaseRows =
    merges.length === 0
      ? []
      : await tx
          .select({
            tag: releases.tag,
            publishedAt: releases.publishedAt,
            repositoryId: releaseCommits.repositoryId,
            sha: releaseCommits.sha,
          })
          .from(releaseCommits)
          .innerJoin(releases, eq(releases.id, releaseCommits.releaseId))
          .where(inArray(releaseCommits.sha, [...new Set(merges.map((m) => m.sha))]));
  const byRelease = new Map<string, { tag: string; publishedAt: Date | null; commitShas: string[] }>();
  for (const r of releaseRows) {
    if (!wanted.has(`${r.repositoryId}\n${r.sha}`)) continue;
    const key = `${r.repositoryId}\n${r.tag}`;
    const entry = byRelease.get(key) ?? { tag: r.tag, publishedAt: r.publishedAt, commitShas: [] };
    entry.commitShas.push(r.sha);
    byRelease.set(key, entry);
  }
  return {
    branches: linkedBranches.map(({ repositoryId: _, ...b }) => b),
    pullRequests: pullRows.map((p) => ({
      number: p.number,
      state: p.status as "open" | "closed" | "merged",
      intoDefault: p.intoDefault,
      mergeCommitSha: p.mergeCommitSha,
    })),
    releases: [...byRelease.values()],
  };
}
