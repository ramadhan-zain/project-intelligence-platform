# T-044 — Release detection and branch states

**Phase:** 5 — Integrations · **Release:** R2 · **Status:** done 2026-12-25 · **Size:** S
**Satisfies:** FR-4.9, BR-007 · **Depends on:** T-013, T-042 · **Gated by:** —
**Files:** `apps/worker/src/processors/git-release.ts`

## Goal

Release events mark merged work as released, and branch / merged / released states are stored per task for the dashboards.

## Acceptance

- [x] Release fixture marks only commits reachable from the tag
- [x] Task with only an open PR shows `active_branch`, never complete
- [x] Tests: `tests/integration/github/releases.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-25: `apps/worker/src/processors/git-release.ts` applies `git.release`: upsert of the release, then the
  provider lists the commits reachable from the tag (`/commits?sha=<tag>`) back to a day before the oldest sha
  no release holds; the known ones go to the new `release_commits` table (migration 0023), each with the first
  release containing it. The `events` worker gets the reader through `createEventJobHandler({ releaseReader })`;
  without one the event fails `no_release_reader` (replayable). A pull request merged into the default branch marks
  its head branch merged. Delivery state is derived when read (`deriveBranchState`, each item against its own
  repository's default branch) and returned as `delivery` by `GET /api/tasks/:taskId/links`; not stored, so it
  never goes stale. Choices: OQ-145. Tests: `tests/integration/github/releases.test.ts` (5). Known limit: a merge
  recorded after its release was processed is credited to the next release.
