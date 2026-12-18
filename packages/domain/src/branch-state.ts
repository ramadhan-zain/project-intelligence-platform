// Branch states of a capability (T-013): FR-4.9, BR-007, BR-009, BR-010. Release detection: OQ-018. States and
// completion: OQ-103. Git activity informs the delivery stage only: it never changes the canonical status.
import type { TaskStatus } from "./progress.js";

export const DELIVERY_STAGES = ["none", "active_branch", "merged", "released"] as const;
export type DeliveryStage = (typeof DELIVERY_STAGES)[number];

export interface BranchLink {
  name: string;
  /** Last commit of the branch; null when unknown. */
  headSha: string | null;
  /** Reachable from the default branch (OQ-018). */
  mergedIntoDefault: boolean;
}

export interface PullRequestLink {
  number: number;
  state: "open" | "closed" | "merged";
  baseBranch: string;
  mergeCommitSha: string | null;
}

export interface ReleaseInfo {
  tag: string;
  /** RFC 3339. */
  publishedAt: string;
  /** Commits reachable from the release tag (OQ-018). */
  commitShas: readonly string[];
}

export interface BranchStateInput {
  /** The task's canonical status, from its source. */
  status: TaskStatus;
  defaultBranch: string;
  branches?: readonly BranchLink[];
  pullRequests?: readonly PullRequestLink[];
  releases?: readonly ReleaseInfo[];
}

export interface BranchState {
  /** Unchanged input status: a commit, merge or release never sets it (BR-009, BR-010). */
  canonical: TaskStatus;
  /** The furthest Git stage reached. */
  stage: DeliveryStage;
  /** Branches and open pull requests not merged into the default branch (BR-007). */
  activeBranches: string[];
  /** Merge commits on the default branch: merged pull requests' merge commits, merged branches' heads. */
  mergeCommits: string[];
  /** The earliest published release containing a merge commit, or null. */
  releasedIn: string | null;
  /** Canonical `done` and not only on unmerged branches (BR-007, OQ-103). */
  completed: boolean;
}

/** The capability's separate states (FR-4.9) from the Git items linked to its task. */
export function deriveBranchState(input: BranchStateInput): BranchState {
  const branches = input.branches ?? [];
  const pulls = input.pullRequests ?? [];

  const mergedPulls = pulls.filter(
    (p) => p.state === "merged" && p.baseBranch === input.defaultBranch && p.mergeCommitSha !== null,
  );
  const mergeCommits = unique([
    ...mergedPulls.map((p) => p.mergeCommitSha as string),
    ...branches.filter((b) => b.mergedIntoDefault && b.headSha !== null).map((b) => b.headSha as string),
  ]);
  const merged = mergedPulls.length > 0 || branches.some((b) => b.mergedIntoDefault);

  const activeBranches = unique([
    ...branches.filter((b) => !b.mergedIntoDefault && b.name !== input.defaultBranch).map((b) => b.name),
    // A pull request merged into another branch is still work off the default branch.
    ...pulls
      .filter((p) => p.state === "open" || (p.state === "merged" && p.baseBranch !== input.defaultBranch))
      .map((p) => `#${p.number}`),
  ]);

  const release = [...(input.releases ?? [])]
    .filter((r) => mergeCommits.some((sha) => r.commitShas.includes(sha)))
    .sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt))[0];

  const stage: DeliveryStage = release
    ? "released"
    : merged
      ? "merged"
      : activeBranches.length > 0
        ? "active_branch"
        : "none";

  return {
    canonical: input.status,
    stage,
    activeBranches,
    mergeCommits,
    releasedIn: release?.tag ?? null,
    completed: input.status === "done" && stage !== "active_branch",
  };
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}
