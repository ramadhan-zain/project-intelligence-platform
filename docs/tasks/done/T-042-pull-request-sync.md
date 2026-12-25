# T-042 — Pull request sync

**Phase:** 5 — Integrations · **Release:** R2 · **Status:** done 2026-12-25 · **Size:** M
**Satisfies:** FR-4.5 · **Depends on:** T-040, T-025, T-051 · **Gated by:** —
**Files:** `apps/worker/src/processors/git-pull-request.ts`

## Goal

Pull request events keep PR records and their status history current: opened, updated, approved, changes requested, merged, closed.

## Acceptance

- [x] Fixture sequence yields correct final status and full history
- [x] Out-of-order delivery resolved by GitHub `updated_at` / action order, not arrival time
- [x] Tests: `tests/integration/github/pull-requests.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-20: from T-051: add the `git.pull_request` processor to `PROCESSORS` in `apps/worker/src/processors/events.ts` (OQ-115); conflicts go through `recordConflicts` (`@pip/db`, OQ-111).
- 2026-12-25: `git.pull_request` processor in `apps/worker/src/processors/git-pull-request.ts`, registered in
  `PROCESSORS`; `applyPullRequestChange` (`packages/db/src/git.ts`) adds a history row per action and sets the
  record only when the action is newest by GitHub time, then stage (OQ-142). Review actions keep the author. A merge
  that becomes the state sends `pull_request.merged`. Git events have one source, so no field conflicts arise and
  `recordConflicts` is not used. The mapping no longer consumes `pull_request.edited` of a closed pull request
  (github-integration.md 1.1). Merged state of linked work: T-044.
