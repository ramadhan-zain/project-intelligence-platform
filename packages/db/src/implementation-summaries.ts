// Implementation summaries (T-065, FR-8.7, OQ-149): what an agent or developer says it implemented for a task,
// whichever path it came by (MCP, REST, an `implementation.summary` event). One row per task and summary identity;
// the pull request and commits it names are resolved against the git records when read.
import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { commits, implementationSummaries, pullRequests, taskPullRequests } from "./schema/git.js";
import type { TenantTransaction } from "./tenant.js";

export type ImplementationSummaryRow = typeof implementationSummaries.$inferSelect;
export type ImplementationSummaryVia = "user" | "agent";

export interface NewImplementationSummary {
  organizationId: string;
  projectId: string;
  taskId: string;
  repositoryId?: string | null;
  summary: string;
  changedFiles: readonly string[];
  pullRequestNumber?: number | null;
  commitShas: readonly string[];
  eventId?: string | null;
  createdVia: ImplementationSummaryVia;
  createdBy?: string | null;
}

const sortedDistinct = (values: readonly string[]) => [...new Set(values)].sort();

/** The summary's identity (OQ-149): trimmed text, sorted distinct commit shas, pull request number. */
export function implementationSummaryDigest(input: {
  summary: string;
  commitShas: readonly string[];
  pullRequestNumber?: number | null;
}): string {
  const key = JSON.stringify([
    input.summary.trim(),
    sortedDistinct(input.commitShas),
    input.pullRequestNumber ?? null,
  ]);
  return createHash("sha256").update(key).digest("hex");
}

/**
 * Stores the summary unless the task already has the same one; `created` says which. A repeat through any path
 * answers the stored row unchanged.
 */
export async function recordImplementationSummary(
  tx: TenantTransaction,
  input: NewImplementationSummary,
): Promise<{ summary: ImplementationSummaryRow; created: boolean }> {
  const digest = implementationSummaryDigest(input);
  const [inserted] = await tx
    .insert(implementationSummaries)
    .values({
      organizationId: input.organizationId,
      projectId: input.projectId,
      taskId: input.taskId,
      repositoryId: input.repositoryId ?? null,
      summary: input.summary.trim(),
      changedFiles: sortedDistinct(input.changedFiles),
      pullRequestNumber: input.pullRequestNumber ?? null,
      commitShas: sortedDistinct(input.commitShas),
      digest,
      eventId: input.eventId ?? null,
      createdVia: input.createdVia,
      createdBy: input.createdBy ?? null,
    })
    .onConflictDoNothing({ target: [implementationSummaries.taskId, implementationSummaries.digest] })
    .returning();
  if (inserted) return { summary: inserted, created: true };
  const [existing] = await tx
    .select()
    .from(implementationSummaries)
    .where(and(eq(implementationSummaries.taskId, input.taskId), eq(implementationSummaries.digest, digest)));
  if (!existing) throw new Error("implementation summary neither inserted nor found");
  return { summary: existing, created: false };
}

export interface SummaryPullRequest {
  id: string;
  number: number;
  title: string;
  status: string;
  url: string;
}

export interface SummaryCommit {
  sha: string;
  /** Null until the platform has the commit. */
  id: string | null;
  url: string | null;
}

export interface ImplementationSummaryView {
  row: ImplementationSummaryRow;
  /** Null when no number was given or the platform has no such pull request yet. */
  pullRequest: SummaryPullRequest | null;
  commits: SummaryCommit[];
}

type PullRequestRow = typeof pullRequests.$inferSelect;

/**
 * The pull request a summary names: the one with that number in its repository when known, else among the
 * task's linked pull requests, else the project's only one with that number.
 */
function pickPullRequest(
  row: ImplementationSummaryRow,
  candidates: readonly PullRequestRow[],
  linkedToTask: ReadonlySet<string>,
): PullRequestRow | null {
  const numbered = candidates.filter((p) => p.number === row.pullRequestNumber);
  if (row.repositoryId) return numbered.find((p) => p.repositoryId === row.repositoryId) ?? null;
  const linked = numbered.filter((p) => linkedToTask.has(p.id));
  if (linked.length === 1) return linked[0] ?? null;
  return numbered.length === 1 ? (numbered[0] ?? null) : null;
}

/** The task's summaries, newest first, with their pull request and commits resolved. */
export async function listImplementationSummaries(
  tx: TenantTransaction,
  taskId: string,
): Promise<ImplementationSummaryView[]> {
  const rows = await tx
    .select()
    .from(implementationSummaries)
    .where(eq(implementationSummaries.taskId, taskId))
    .orderBy(desc(implementationSummaries.createdAt), asc(implementationSummaries.id));
  const first = rows[0];
  if (!first) return [];
  const projectId = first.projectId;

  const numbers = [...new Set(rows.flatMap((r) => (r.pullRequestNumber ? [r.pullRequestNumber] : [])))];
  const shas = [...new Set(rows.flatMap((r) => r.commitShas))];
  const [prRows, linkRows, commitRows] = await Promise.all([
    numbers.length
      ? tx
          .select()
          .from(pullRequests)
          .where(and(eq(pullRequests.projectId, projectId), inArray(pullRequests.number, numbers)))
      : Promise.resolve([] as PullRequestRow[]),
    numbers.length
      ? tx
          .select({ id: taskPullRequests.pullRequestId })
          .from(taskPullRequests)
          .where(and(eq(taskPullRequests.taskId, taskId), eq(taskPullRequests.suppressed, false)))
      : Promise.resolve([] as { id: string }[]),
    shas.length
      ? tx
          .select({ id: commits.id, sha: commits.sha, url: commits.url, repositoryId: commits.repositoryId })
          .from(commits)
          .where(and(eq(commits.projectId, projectId), inArray(commits.sha, shas)))
      : Promise.resolve([] as { id: string; sha: string; url: string | null; repositoryId: string }[]),
  ]);
  const linked = new Set(linkRows.map((l) => l.id));

  return rows.map((row) => {
    const pr = row.pullRequestNumber ? pickPullRequest(row, prRows, linked) : null;
    return {
      row,
      pullRequest: pr
        ? { id: pr.id, number: pr.number, title: pr.title, status: pr.status, url: pr.url }
        : null,
      commits: row.commitShas.map((sha) => {
        const found =
          commitRows.find(
            (c) => c.sha === sha && (!row.repositoryId || c.repositoryId === row.repositoryId),
          ) ?? null;
        return { sha, id: found?.id ?? null, url: found?.url ?? null };
      }),
    };
  });
}
