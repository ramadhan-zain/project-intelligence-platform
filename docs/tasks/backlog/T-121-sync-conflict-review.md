# T-121 — Sync conflict review

**Phase:** 4 — Services / API · **Release:** R2 · **Status:** ready · **Size:** M
**Satisfies:** BR-006, FR-9.9 · **Depends on:** T-051 · **Gated by:** —
**Files:** `apps/api/src/routes/conflicts.ts`, `packages/contracts/src/api/conflicts.ts`, `packages/db/src/sync.ts`

## Goal

Project managers see the conflicts the event processor recorded (`sync_conflicts`, OQ-111) and mark each one resolved, so no conflicting update is lost unseen.

## Acceptance

- [ ] `GET` lists a project's open conflicts (and resolved ones on request), paged, for members who may manage the project
- [ ] Resolving a conflict sets `resolved_at` / `resolved_by` and is audited; the stored value is not changed by it
- [ ] Contract and OpenAPI snapshot updated
- [ ] Tests: `tests/integration/api/conflicts.test.ts`

## Notes

- 2026-12-20: created by T-051 close. `listConflicts(tx, projectId)` exists in `@pip/db`; resolving and the screen
  (project or task detail) are not built. Who may resolve: proposed as the task-edit permission (OQ-007).
