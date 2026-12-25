// Pull request events (T-042, FR-4.3, FR-4.5, FR-2.7, OQ-142): each `git.pull_request` adds a status history row
// and, when it is the newest action by GitHub's time, sets the record's state, so redelivery or late delivery
// never moves a pull request back. A merge is announced on the project's realtime stream. Task links from title,
// body and branch: T-043; merged state of linked work: T-044.
import type { GitPullRequestPayloadV1 } from "@pip/contracts";
import {
  applyPullRequestChange,
  notifyProjectChange,
  type ProjectEvent,
  type TenantTransaction,
} from "@pip/db";
import { gitScope } from "./git-push.js";
import type { Outcome } from "./outcome.js";

/** Review actions name the reviewer as `author`, not the pull request's author. */
const REVIEW_ACTIONS = new Set(["approved", "changes_requested"]);

export async function processPullRequest(
  tx: TenantTransaction,
  event: ProjectEvent,
  payload: GitPullRequestPayloadV1,
): Promise<Outcome> {
  const scope = gitScope(event);
  if (!scope) return { result: "skipped", reason: "no_repository" };
  const author = REVIEW_ACTIONS.has(payload.action) ? null : payload.author;
  const applied = await applyPullRequestChange(tx, scope, {
    number: payload.number,
    action: payload.action,
    occurredAt: event.occurredAt,
    eventId: event.id,
    title: payload.title,
    body: payload.body,
    headBranch: payload.head_branch,
    baseBranch: payload.base_branch,
    headSha: payload.head_sha ?? null,
    author: author ? { name: author.name, login: author.login ?? null } : null,
    url: payload.url,
    mergedAt: payload.merged_at ? new Date(payload.merged_at) : null,
    mergeCommitSha: payload.merge_commit_sha ?? null,
  });
  const pr = applied.pullRequest;
  if (applied.current && pr.status === "merged" && applied.previousStatus !== "merged") {
    await notifyProjectChange(tx, {
      type: "pull_request.merged",
      entity_type: "pull_request",
      entity_id: pr.id,
      project_id: pr.projectId,
      change: applied.created ? "created" : "updated",
      occurred_at: event.occurredAt.toISOString(),
    });
  }
  return { result: "applied", reason: null };
}
