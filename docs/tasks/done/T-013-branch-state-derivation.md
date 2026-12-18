# T-013 — Branch state derivation

**Phase:** 2 — Domain · **Release:** R2 · **Status:** done 2026-12-18 · **Size:** S
**Satisfies:** FR-4.9, BR-007, BR-009, BR-010 · **Depends on:** — · **Gated by:** —
**Files:** `packages/domain/src/branch-state.ts`

## Goal

A pure function derives a capability's state (canonical, active branch, merged, released) from its links to branches, PRs, merges and releases, never marking work done from commits or merges alone.

## Acceptance

- [x] Unmerged branch work is `active_branch`, never counted as done (BR-007)
- [x] A commit or a merge alone never changes task status to `done` (BR-009, BR-010)
- [x] Release containing the merge commit → `released`
- [x] Tests: `tests/unit/domain/branch-state.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: done. `packages/domain/src/branch-state.ts`: `deriveBranchState({ status, defaultBranch, branches,
  pullRequests, releases })` → `{ canonical, stage, activeBranches, mergeCommits, releasedIn, completed }`
  (OQ-103). `canonical` is the input status untouched, so no Git event can set `done` (BR-009, BR-010); a pull
  request merged into a branch other than the default stays active-branch work; `completed` needs canonical
  `done` and not only unmerged branches (BR-007). Follow-up for T-044: feed it the task's linked branches, pull
  requests and releases (commits reachable from the tag, OQ-018) and store or serve the result.
