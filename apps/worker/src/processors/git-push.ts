// Branch and commit events (T-041, FR-4.3, FR-4.4, FR-4.8, OQ-141): `git.branch_created` stores the branch,
// `git.push` moves its head (or marks it deleted), `git.commit_created` stores the commit with its changed files.
// Commits and branches are keyed on the repository's sha and name, so a redelivery or a commit seen on a second
// branch is stored once. A push to the default branch also syncs task and document sources: intake queues that
// incremental sync (T-053, OQ-139). A branch is linked to the tasks its name names, a commit to those of its
// message (T-043).
import type {
  GitBranchCreatedPayloadV1 as BranchCreated,
  GitCommitCreatedPayloadV1 as CommitCreated,
  GitPushPayloadV1 as Push,
} from "@pip/contracts";
import {
  findGitItem,
  type GitScope,
  getBranch,
  markBranchDeleted,
  NULL_SHA,
  type ProjectEvent,
  pushAppliedFrom,
  recordBranchCreated,
  recordCommit,
  setBranchHead,
  type TenantTransaction,
} from "@pip/db";
import type { Outcome } from "./outcome.js";
import { linkGitItem } from "./task-links.js";

const BRANCH_REF = "refs/heads/";
const APPLIED: Outcome = { result: "applied", reason: null };

/** The repository of a git event; null for one stored without a repository (it has nothing to apply to). */
export function gitScope(event: ProjectEvent): GitScope | null {
  if (!event.repositoryId) return null;
  return {
    organizationId: event.organizationId,
    projectId: event.projectId,
    repositoryId: event.repositoryId,
  };
}

const NO_REPOSITORY: Outcome = { result: "skipped", reason: "no_repository" };

export async function processBranchCreated(
  tx: TenantTransaction,
  event: ProjectEvent,
  payload: BranchCreated,
): Promise<Outcome> {
  const scope = gitScope(event);
  if (!scope) return NO_REPOSITORY;
  await recordBranchCreated(tx, scope, payload.name);
  await linkBranch(tx, scope, payload.name, event.occurredAt);
  return APPLIED;
}

/**
 * Moves the branch's head to `after` (OQ-141): unless an applied push of the branch started at `after`, i.e. this
 * push is older than one already applied and arrived late. `after` of all zeros deleted the branch.
 */
export async function processPush(
  tx: TenantTransaction,
  event: ProjectEvent,
  payload: Push,
): Promise<Outcome> {
  const scope = gitScope(event);
  if (!scope) return NO_REPOSITORY;
  if (!payload.ref.startsWith(BRANCH_REF)) return { result: "skipped", reason: "not_a_branch" };
  const name = payload.ref.slice(BRANCH_REF.length);

  if (payload.after === NULL_SHA) {
    const deleted = await markBranchDeleted(tx, scope.repositoryId, name, event.occurredAt);
    return deleted ? APPLIED : { result: "skipped", reason: "unknown_branch" };
  }
  const branch = await getBranch(tx, scope.repositoryId, name);
  if (branch?.headSha === payload.after && branch.deletedAt === null) return APPLIED;
  if (branch?.headSha && branch.headSha !== payload.before && !payload.forced) {
    // Out of order: a newer push of this branch already moved past `after`.
    if (await pushAppliedFrom(tx, scope.repositoryId, name, payload.after)) {
      return { result: "skipped", reason: "superseded" };
    }
  }
  await setBranchHead(tx, scope, name, payload.after);
  await linkBranch(tx, scope, name, event.occurredAt);
  return APPLIED;
}

async function linkBranch(tx: TenantTransaction, scope: GitScope, name: string, at: Date) {
  const branch = await findGitItem(tx, "branch", scope.repositoryId, name);
  if (branch) await linkGitItem(tx, "branch", branch.id, at);
}

export async function processCommitCreated(
  tx: TenantTransaction,
  event: ProjectEvent,
  payload: CommitCreated,
): Promise<Outcome> {
  const scope = gitScope(event);
  if (!scope) return NO_REPOSITORY;
  const commit = await recordCommit(tx, scope, {
    sha: payload.sha,
    message: payload.message,
    // The provider may know only the account, or only the address.
    authorName: payload.author.name ?? payload.author.login ?? payload.author.email ?? "",
    authorEmail: payload.author.email ?? null,
    authorLogin: payload.author.login ?? null,
    committedAt: new Date(payload.committed_at),
    branch: payload.branch,
    changedFiles: [...new Set(payload.changed_files)],
    url: payload.url ?? null,
  });
  // A known commit's message never changes: its links were found when it was stored.
  if (commit.created) await linkGitItem(tx, "commit", commit.id, event.occurredAt);
  return APPLIED;
}
