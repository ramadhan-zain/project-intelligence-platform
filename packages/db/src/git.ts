// Git activity from provider events (T-041, T-042, FR-4.3 – FR-4.5, FR-4.8, OQ-141, OQ-142): branches and their
// head, commits with their changed files, pull requests with their status history. Every write is keyed on the
// provider's identity (repository + name, sha, number), so the same activity seen twice is stored once.
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { projectEvents, syncResults } from "./schema/events.js";
import {
  branches,
  commits,
  pullRequestStatusHistory,
  pullRequests,
  releaseCommits,
  releases,
} from "./schema/git.js";
import { repositories } from "./schema/tenancy.js";
import type { TenantTransaction } from "./tenant.js";

/** The repository a git event belongs to. */
export interface GitScope {
  organizationId: string;
  projectId: string;
  repositoryId: string;
}

export type Branch = typeof branches.$inferSelect;
export type Commit = typeof commits.$inferSelect;
export type PullRequest = typeof pullRequests.$inferSelect;
export type PullRequestStatus = "open" | "closed" | "merged";
export type PullRequestHistoryAction =
  | "opened"
  | "updated"
  | "approved"
  | "changes_requested"
  | "merged"
  | "closed";

/** The object name git uses for "no commit": a push with it as `after` deleted the branch. */
export const NULL_SHA = "0".repeat(40);

const scoped = (scope: GitScope) => ({
  organizationId: scope.organizationId,
  projectId: scope.projectId,
  repositoryId: scope.repositoryId,
});

/** The branch named `name`, or null. */
export async function getBranch(
  tx: TenantTransaction,
  repositoryId: string,
  name: string,
): Promise<Branch | null> {
  const [row] = await tx
    .select()
    .from(branches)
    .where(and(eq(branches.repositoryId, repositoryId), eq(branches.name, name)))
    .for("update");
  return row ?? null;
}

/**
 * A branch created at the provider: stored when unknown, brought back when it was deleted. A known branch keeps
 * its head. True when the row was inserted or brought back.
 */
export async function recordBranchCreated(
  tx: TenantTransaction,
  scope: GitScope,
  name: string,
): Promise<boolean> {
  const inserted = await tx
    .insert(branches)
    .values({ ...scoped(scope), name })
    .onConflictDoNothing({ target: [branches.repositoryId, branches.name] })
    .returning({ id: branches.id });
  if (inserted.length > 0) return true;
  const revived = await tx
    .update(branches)
    .set({ deletedAt: null })
    .where(
      and(
        eq(branches.repositoryId, scope.repositoryId),
        eq(branches.name, name),
        sql`${branches.deletedAt} is not null`,
      ),
    )
    .returning({ id: branches.id });
  return revived.length > 0;
}

/** Sets the branch's head (and creates the branch if unknown); a deleted branch is brought back. */
export async function setBranchHead(
  tx: TenantTransaction,
  scope: GitScope,
  name: string,
  headSha: string,
): Promise<void> {
  await tx
    .insert(branches)
    .values({ ...scoped(scope), name, headSha })
    .onConflictDoUpdate({
      target: [branches.repositoryId, branches.name],
      set: { headSha, deletedAt: null, updatedAt: new Date() },
    });
}

/** Marks the branch deleted at the provider; the row stays for history. False when unknown or already deleted. */
export async function markBranchDeleted(
  tx: TenantTransaction,
  repositoryId: string,
  name: string,
  at: Date,
): Promise<boolean> {
  const rows = await tx
    .update(branches)
    .set({ deletedAt: at })
    .where(
      and(
        eq(branches.repositoryId, repositoryId),
        eq(branches.name, name),
        sql`${branches.deletedAt} is null`,
      ),
    )
    .returning({ id: branches.id });
  return rows.length > 0;
}

/**
 * True when an applied `git.push` of this branch started from `sha` (its `before`): a push ending at `sha` is
 * then older than one already applied, and must not move the head back (OQ-141).
 */
export async function pushAppliedFrom(
  tx: TenantTransaction,
  repositoryId: string,
  branch: string,
  sha: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: projectEvents.id })
    .from(projectEvents)
    .innerJoin(syncResults, eq(syncResults.eventId, projectEvents.id))
    .where(
      and(
        eq(projectEvents.repositoryId, repositoryId),
        eq(projectEvents.eventType, "git.push"),
        eq(projectEvents.entityExternalId, branch),
        eq(syncResults.result, "applied"),
        sql`${projectEvents.payload}->>'before' = ${sha}`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** A commit as the provider reports it (FR-4.4). */
export interface GitCommit {
  sha: string;
  message: string;
  authorName: string;
  authorEmail: string | null;
  authorLogin: string | null;
  committedAt: Date;
  branch: string | null;
  changedFiles: string[];
  url: string | null;
}

/** Stores the commit unless the repository has it; a known commit is never changed. Its id, and whether it was new. */
export async function recordCommit(
  tx: TenantTransaction,
  scope: GitScope,
  commit: GitCommit,
): Promise<{ id: string; created: boolean }> {
  const [inserted] = await tx
    .insert(commits)
    .values({ ...scoped(scope), ...commit })
    .onConflictDoNothing({ target: [commits.repositoryId, commits.sha] })
    .returning({ id: commits.id });
  if (inserted) return { id: inserted.id, created: true };
  const [known] = await tx
    .select({ id: commits.id })
    .from(commits)
    .where(and(eq(commits.repositoryId, scope.repositoryId), eq(commits.sha, commit.sha)));
  if (!known) throw new Error(`commit ${commit.sha} vanished`);
  return { id: known.id, created: false };
}

/** One `git.pull_request` event as the processor applies it (FR-4.5). */
export interface PullRequestChange {
  number: number;
  action: PullRequestHistoryAction;
  /** GitHub's time of the action (`updated_at`, or the review's `submitted_at`). */
  occurredAt: Date;
  eventId: string;
  title: string;
  body: string | null;
  headBranch: string;
  baseBranch: string;
  headSha: string | null;
  /** The pull request's author; null for review actions, whose payload names the reviewer. */
  author: { name: string | null; login: string | null } | null;
  url: string;
  mergedAt: Date | null;
  mergeCommitSha: string | null;
}

/**
 * Order of actions that GitHub stamps with the same time: a later stage wins the tie (OQ-142). Closing and merging
 * end a pull request; a review comes before them; an update before a review.
 */
export const PULL_REQUEST_ACTION_RANK: Record<PullRequestHistoryAction, number> = {
  opened: 0,
  updated: 1,
  approved: 2,
  changes_requested: 2,
  closed: 3,
  merged: 3,
};

/** The status a pull request has after `change` (OQ-142). */
export function pullRequestStatusAfter(
  change: Pick<PullRequestChange, "action" | "mergedAt">,
): PullRequestStatus {
  if (change.action === "merged" || change.mergedAt !== null) return "merged";
  if (change.action === "closed") return "closed";
  return "open";
}

export interface PullRequestApplied {
  pullRequest: PullRequest;
  created: boolean;
  /** The event is the newest the pull request has seen, so its state is now the record's. */
  current: boolean;
  /** Status before the event; null when it created the record. */
  previousStatus: PullRequestStatus | null;
}

/**
 * Applies one pull request action: a history row with the status after it, always; the record's fields only when
 * the action is the newest by GitHub's time, then by action rank, so delivery order never decides the state
 * (OQ-142). History is append-only: an action that arrives late is placed by its own time.
 */
export async function applyPullRequestChange(
  tx: TenantTransaction,
  scope: GitScope,
  change: PullRequestChange,
): Promise<PullRequestApplied> {
  const status = pullRequestStatusAfter(change);
  const mergedAt = status === "merged" ? (change.mergedAt ?? change.occurredAt) : null;
  const fields = {
    title: change.title,
    body: change.body ?? "",
    headBranch: change.headBranch,
    baseBranch: change.baseBranch,
    ...(change.headSha ? { headSha: change.headSha } : {}),
    status,
    mergedAt,
    mergeCommitSha: status === "merged" ? change.mergeCommitSha : null,
    closedAt: status === "open" ? null : (mergedAt ?? change.occurredAt),
    url: change.url,
    ...(change.author ? { authorName: change.author.name, authorLogin: change.author.login } : {}),
  };

  const inserted = await tx
    .insert(pullRequests)
    .values({ ...scoped(scope), number: change.number, ...fields })
    .onConflictDoNothing({ target: [pullRequests.repositoryId, pullRequests.number] })
    .returning();
  let pullRequest = inserted[0];
  const created = pullRequest !== undefined;
  let current = created;
  let previousStatus: PullRequestStatus | null = null;

  if (!pullRequest) {
    const [existing] = await tx
      .select()
      .from(pullRequests)
      .where(and(eq(pullRequests.repositoryId, scope.repositoryId), eq(pullRequests.number, change.number)))
      .for("update");
    if (!existing) throw new Error(`pull request ${change.number} vanished`);
    previousStatus = existing.status as PullRequestStatus;
    const history = await tx
      .select({ action: pullRequestStatusHistory.action, occurredAt: pullRequestStatusHistory.occurredAt })
      .from(pullRequestStatusHistory)
      .where(eq(pullRequestStatusHistory.pullRequestId, existing.id))
      .orderBy(desc(pullRequestStatusHistory.occurredAt));
    const rank = PULL_REQUEST_ACTION_RANK[change.action];
    current = history.every(
      (h) =>
        h.occurredAt.getTime() < change.occurredAt.getTime() ||
        (h.occurredAt.getTime() === change.occurredAt.getTime() &&
          PULL_REQUEST_ACTION_RANK[h.action as PullRequestHistoryAction] <= rank),
    );
    pullRequest = existing;
    if (current) {
      const [updated] = await tx
        .update(pullRequests)
        .set({ ...fields, updatedAt: new Date() })
        .where(eq(pullRequests.id, existing.id))
        .returning();
      if (updated) pullRequest = updated;
    }
  }

  await tx.insert(pullRequestStatusHistory).values({
    organizationId: scope.organizationId,
    projectId: scope.projectId,
    pullRequestId: pullRequest.id,
    action: change.action,
    status,
    occurredAt: change.occurredAt,
    eventId: change.eventId,
  });
  return { pullRequest, created, current, previousStatus };
}

/** A pull request's status history, oldest first (FR-4.5). */
export async function listPullRequestHistory(tx: TenantTransaction, pullRequestId: string) {
  return tx
    .select({
      action: pullRequestStatusHistory.action,
      status: pullRequestStatusHistory.status,
      occurredAt: pullRequestStatusHistory.occurredAt,
      eventId: pullRequestStatusHistory.eventId,
    })
    .from(pullRequestStatusHistory)
    .where(eq(pullRequestStatusHistory.pullRequestId, pullRequestId))
    .orderBy(pullRequestStatusHistory.occurredAt, pullRequestStatusHistory.createdAt);
}

/** The repository's default branch; null when the organization has no such repository. */
export async function repositoryDefaultBranch(
  tx: TenantTransaction,
  repositoryId: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ defaultBranch: repositories.defaultBranch })
    .from(repositories)
    .where(eq(repositories.id, repositoryId));
  return row?.defaultBranch ?? null;
}

/**
 * A pull request merged into the default branch merges its head branch (OQ-018, T-044): the branch is marked
 * merged at `at`, with the pull request's head as its head when it has none. Returns the branch's id, or null
 * when the repository does not know the branch.
 */
export async function markBranchMerged(
  tx: TenantTransaction,
  repositoryId: string,
  name: string,
  at: Date,
): Promise<string | null> {
  const [row] = await tx
    .update(branches)
    .set({
      mergedIntoDefault: true,
      mergedAt: sql`coalesce(${branches.mergedAt}, ${at.toISOString()}::timestamptz)`,
      updatedAt: new Date(),
    })
    .where(and(eq(branches.repositoryId, repositoryId), eq(branches.name, name)))
    .returning({ id: branches.id });
  return row?.id ?? null;
}

export type Release = typeof releases.$inferSelect;

/** A `git.release` as the processor applies it (OQ-039). */
export interface ReleaseChange {
  tag: string;
  name: string | null;
  publishedAt: Date;
  targetCommitish: string;
  url: string;
}

/** Stores the release, or brings a known tag's name, time, target and link up to date. */
export async function upsertRelease(
  tx: TenantTransaction,
  scope: GitScope,
  change: ReleaseChange,
): Promise<Release> {
  const fields = {
    name: change.name,
    publishedAt: change.publishedAt,
    targetCommitish: change.targetCommitish,
    url: change.url,
  };
  const [row] = await tx
    .insert(releases)
    .values({ ...scoped(scope), tag: change.tag, ...fields })
    .onConflictDoUpdate({
      target: [releases.repositoryId, releases.tag],
      set: { ...fields, updatedAt: new Date() },
    })
    .returning();
  if (!row) throw new Error(`release ${change.tag} not stored`);
  return row;
}

/**
 * The shas of the repository that no release contains yet, with the time each was made: its commits, merge
 * commits of merged pull requests and heads of merged branches (OQ-145). Oldest first.
 */
export async function unreleasedShas(
  tx: TenantTransaction,
  repositoryId: string,
): Promise<{ sha: string; at: Date }[]> {
  const [commitRows, pullRows, branchRows, released] = await Promise.all([
    tx
      .select({ sha: commits.sha, at: commits.committedAt })
      .from(commits)
      .where(eq(commits.repositoryId, repositoryId)),
    tx
      .select({ sha: pullRequests.mergeCommitSha, at: pullRequests.mergedAt })
      .from(pullRequests)
      .where(and(eq(pullRequests.repositoryId, repositoryId), isNotNull(pullRequests.mergeCommitSha))),
    tx
      .select({ sha: branches.headSha, at: branches.mergedAt })
      .from(branches)
      .where(
        and(
          eq(branches.repositoryId, repositoryId),
          eq(branches.mergedIntoDefault, true),
          isNotNull(branches.headSha),
        ),
      ),
    tx
      .select({ sha: releaseCommits.sha })
      .from(releaseCommits)
      .where(eq(releaseCommits.repositoryId, repositoryId)),
  ]);
  const done = new Set(released.map((r) => r.sha));
  const out = new Map<string, Date>();
  for (const row of [...commitRows, ...pullRows, ...branchRows]) {
    if (!row.sha || done.has(row.sha)) continue;
    const at = row.at ?? new Date(0);
    const seen = out.get(row.sha);
    if (!seen || at < seen) out.set(row.sha, at);
  }
  return [...out.entries()].map(([sha, at]) => ({ sha, at })).sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** Records the shas as contained in the release; a sha another release already contains keeps that one. */
export async function recordReleaseCommits(
  tx: TenantTransaction,
  release: Release,
  shas: readonly string[],
): Promise<number> {
  if (shas.length === 0) return 0;
  const rows = await tx
    .insert(releaseCommits)
    .values(
      [...new Set(shas)].map((sha) => ({
        organizationId: release.organizationId,
        projectId: release.projectId,
        repositoryId: release.repositoryId,
        releaseId: release.id,
        sha,
      })),
    )
    .onConflictDoNothing({ target: [releaseCommits.repositoryId, releaseCommits.sha] })
    .returning({ sha: releaseCommits.sha });
  return rows.length;
}

/** The shas recorded for the release, sorted. */
export async function listReleaseCommits(tx: TenantTransaction, releaseId: string): Promise<string[]> {
  const rows = await tx
    .select({ sha: releaseCommits.sha })
    .from(releaseCommits)
    .where(eq(releaseCommits.releaseId, releaseId))
    .orderBy(releaseCommits.sha);
  return rows.map((r) => r.sha);
}
