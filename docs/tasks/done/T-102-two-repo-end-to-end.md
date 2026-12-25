# T-102 — Two repo end to end

**Phase:** 9 — Testing · **Release:** R2 · **Status:** done 2026-12-25 · **Size:** M
**Satisfies:** FR-1.7, AC-1, AC-2 · **Depends on:** T-052, T-006 · **Gated by:** —
**Files:** `tests/integration/e2e/two-repos.test.ts`

## Goal

End-to-end through the mock: connect `repo-a` and `repo-b` to one project, sync, and see both repositories' tasks and documents in canonical form.

## Acceptance

- [x] Both repos synchronized into one project with their own conventions
- [x] Task board query returns tasks from both with correct canonical statuses
- [x] Tests: `tests/integration/e2e/two-repos.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-25: through REST (register), the signed installation webhook (connect), the initial sync jobs it queues
  run with the GitHub reader over the mock, then the task list, counts by repository and document list. `repo-b` is
  copied to a scratch folder with its own `.project-sync.yaml` (`title: line`, its status words), since the fixture
  has none and is never edited (fixtures README).
