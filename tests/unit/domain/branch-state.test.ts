// Branch states (T-013, FR-4.9, BR-007, BR-009, BR-010, OQ-018, OQ-103).
import { type BranchStateInput, deriveBranchState } from "@pip/domain";
import { describe, expect, it } from "vitest";

const base: BranchStateInput = { status: "in_progress", defaultBranch: "main" };
const featureBranch = { name: "feature/TASK-1", headSha: "aaa", mergedIntoDefault: false };

describe("deriveBranchState", () => {
  it("has no stage without Git links; a task without code counts by its status", () => {
    expect(deriveBranchState(base)).toMatchObject({ stage: "none", completed: false, releasedIn: null });
    expect(deriveBranchState({ ...base, status: "done" }).completed).toBe(true);
  });

  it("keeps unmerged branch work as active_branch, never completed (BR-007)", () => {
    const state = deriveBranchState({
      ...base,
      status: "done",
      branches: [featureBranch],
      pullRequests: [{ number: 7, state: "open", baseBranch: "main", mergeCommitSha: null }],
    });
    expect(state).toEqual({
      canonical: "done",
      stage: "active_branch",
      activeBranches: ["feature/TASK-1", "#7"],
      mergeCommits: [],
      releasedIn: null,
      completed: false,
    });
  });

  it("never changes the canonical status for commits, merges or releases (BR-009, BR-010)", () => {
    const state = deriveBranchState({
      ...base,
      branches: [{ ...featureBranch, mergedIntoDefault: true }],
      pullRequests: [{ number: 7, state: "merged", baseBranch: "main", mergeCommitSha: "m1" }],
      releases: [{ tag: "v1.0.0", publishedAt: "2027-01-10T00:00:00Z", commitShas: ["m1"] }],
    });
    expect(state.canonical).toBe("in_progress");
    expect(state.stage).toBe("released");
    expect(state.completed).toBe(false);
  });

  it("is merged when a pull request is merged into the default branch, not into another one", () => {
    const intoDevelop = deriveBranchState({
      ...base,
      pullRequests: [{ number: 3, state: "merged", baseBranch: "develop", mergeCommitSha: "d1" }],
    });
    expect(intoDevelop).toMatchObject({ stage: "active_branch", activeBranches: ["#3"], mergeCommits: [] });
    const intoMain = deriveBranchState({
      ...base,
      status: "done",
      pullRequests: [
        { number: 4, state: "merged", baseBranch: "main", mergeCommitSha: "m4" },
        { number: 5, state: "closed", baseBranch: "main", mergeCommitSha: null },
      ],
    });
    expect(intoMain).toMatchObject({
      stage: "merged",
      mergeCommits: ["m4"],
      activeBranches: [],
      completed: true,
    });
  });

  it("is released in the earliest release containing a merge commit (OQ-018)", () => {
    const state = deriveBranchState({
      ...base,
      branches: [{ ...featureBranch, mergedIntoDefault: true, headSha: "h1" }],
      releases: [
        { tag: "v1.2.0", publishedAt: "2027-03-01T00:00:00Z", commitShas: ["h1", "x"] },
        { tag: "v1.1.0", publishedAt: "2027-02-01T00:00:00Z", commitShas: ["h1"] },
        { tag: "v1.0.0", publishedAt: "2027-01-01T00:00:00Z", commitShas: ["x"] },
      ],
    });
    expect(state).toMatchObject({ stage: "released", releasedIn: "v1.1.0", mergeCommits: ["h1"] });
  });

  it("ignores the default branch itself and unknown heads", () => {
    const state = deriveBranchState({
      ...base,
      branches: [
        { name: "main", headSha: "z", mergedIntoDefault: false },
        { name: "feature/x", headSha: null, mergedIntoDefault: true },
      ],
    });
    expect(state).toMatchObject({ stage: "merged", activeBranches: [], mergeCommits: [] });
  });
});
