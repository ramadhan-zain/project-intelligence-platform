# T-121 — Sync conflict review

**Phase:** 4 — Services / API · **Release:** R2 · **Status:** done 2026-12-22 · **Size:** M
**Satisfies:** BR-006, FR-9.9 · **Depends on:** T-051 · **Gated by:** —
**Files:** `apps/api/src/routes/conflicts.ts`, `packages/contracts/src/api/conflicts.ts`, `packages/db/src/sync.ts`

## Goal

Project managers see the conflicts the event processor recorded (`sync_conflicts`, OQ-111) and mark each one resolved, so no conflicting update is lost unseen.

## Acceptance

- [x] `GET` lists a project's open conflicts (and resolved ones on request), paged, for members who may manage the project
- [x] Resolving a conflict sets `resolved_at` / `resolved_by` and is audited; the stored value is not changed by it
- [x] Contract and OpenAPI snapshot updated
- [x] Tests: `tests/integration/api/conflicts.test.ts`

## Notes

- 2026-12-20: created by T-051 close. `listConflicts(tx, projectId)` exists in `@pip/db`; resolving and the screen
  (project or task detail) are not built. Who may resolve: proposed as the task-edit permission (OQ-007).
- 2026-12-22: `GET /api/projects/:projectId/conflicts` (keyset cursor on `(created_at, id)`, `?resolved=true`) and
  `POST …/conflicts/:conflictId/resolve` in `apps/api/src/routes/conflicts.ts`; contract `packages/contracts/src/api/conflicts.ts`
  (REST 1.14, `openapi.json` regenerated); `listConflicts` takes `before`, new `resolveConflict` in `packages/db/src/sync.ts`
  sets `resolved_at` / `resolved_by` and audits `sync_conflict.resolved` (new `AUDIT_ACTIONS` value) once. Both
  routes need `project.manage` (OQ-124, new, assumed). No migration. The review screen is not built: a follow-up for the
  project or task detail screens (T-072 / T-073).
- 2026-12-22: closed. Lint, unit and integration tests green (counts in the PR), trace green.
