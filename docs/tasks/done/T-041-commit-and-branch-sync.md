# T-041 — Commit and branch sync

**Phase:** 5 — Integrations · **Release:** R2 · **Status:** done 2026-12-25 · **Size:** M
**Satisfies:** FR-4.3, FR-4.4, FR-4.8 · **Depends on:** T-040, T-025, T-051 · **Gated by:** —
**Files:** `apps/worker/src/processors/git-push.ts`

## Goal

Push and branch-create events create commits (with changed files) and branches, and trigger incremental sync when task or doc sources changed.

## Acceptance

- [x] Push fixture → commits and files stored once, even on redelivery
- [x] Push touching `BACKLOG.md` enqueues an incremental task sync
- [x] Tests: `tests/integration/github/push.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-20: from T-051: add the `git.*` processors to `PROCESSORS` in `apps/worker/src/processors/events.ts`; until then those events are `skipped` / `unsupported_event_type` (OQ-115) and are not processed again on their own.
- 2026-12-25: `git.branch_created`, `git.push` and `git.commit_created` processors in
  `apps/worker/src/processors/git-push.ts`, registered in `PROCESSORS`; writes in `packages/db/src/git.ts`
  (`recordBranchCreated`, `setBranchHead`, `markBranchDeleted`, `pushAppliedFrom`, `recordCommit`). A commit is
  stored once per repository and sha; a push moves the branch head unless it is late (`skipped` / `superseded`);
  `after` of all zeros marks the branch deleted (OQ-141). The incremental sync of a default-branch push was already
  queued at intake by T-053; the test proves it for a push touching `BACKLOG.md`. Shared harness
  `tests/integration/github/git-world.ts` (own GitHub owner per file, connected integrations, `drain()` runs the
  processor). Task links from branch names and messages stay with T-043.
