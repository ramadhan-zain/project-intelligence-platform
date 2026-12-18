# T-034 — Task api with source ownership

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** M
**Satisfies:** FR-5.1, FR-5.2, FR-5.3, FR-5.4, FR-5.5, FR-8.3 · **Depends on:** T-022, T-016 · **Gated by:** —
**Files:** `apps/api/src/routes/tasks.ts`, `apps/api/src/services/tasks.ts`

## Goal

Platform-native tasks can be created and updated (assignment, status, priority, labels, start and due date, dependencies, comments) with history; edits to fields owned by an external source are refused with a clear reason.

## Acceptance

- [x] `PATCH` of `status` on a Markdown-sourced task → 422 `source_owned` (rest-api-contract.md §Errors)
- [x] History endpoint returns version rows
- [x] Dependency cycles refused
- [x] `start_date` editable on platform-native tasks; `start_date` after `due_date` refused (OQ-035)
- [x] Tests: `tests/integration/api/tasks.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-11-20: `start_date` added for the Gantt view (D-006, OQ-035).
- 2026-11-30: write tasks only through `createTask` / `updateTask` (`packages/db/src/tasks.ts`, T-022); a direct update writes no version row.
- 2026-12-18: from T-038: queue the realtime change with `notifyProjectChange(tx, notice)` (`@pip/db`) in the same transaction as the write (task created or changed through the API: `task.changed`); PostgreSQL delivers it on commit only (OQ-081).
- 2026-12-18: done. Routes in `packages/contracts/src/api/tasks.ts` (REST contract 1.9): list, create, read,
  `PATCH` (If-Match), history, comments, dependencies (OQ-091). Ownership in `apps/api/src/services/tasks.ts`:
  `ownerOf` over `DEFAULT_AUTHORITY` plus the integration's `configuration.authority` (OQ-090); broken overrides
  fail closed (nothing editable); only a changed value of a source-owned field is refused, so a form sending the
  whole task works. API `assignee_id` maps to the canonical `assignee` field. Cycles: recursive walk under a
  per-project advisory lock, `409 dependency_cycle` naming the path (OQ-092). Assignee checked with the domain
  `can(…, "project.read")` (OQ-093). `/api/tasks/:taskId` resolves its organization through
  `app.find_task_scope` (migration 0010), like `find_project_organization`. Task changes are versioned, not
  audited. Follow-ups: share actors are not loaded by `requireProject` yet, so a share's `comment` permission
  does not reach comments (T-082); agent marker on tasks and comments is T-064; `make lint` needs Node 22 for
  dependency-cruiser (T-118).
- 2026-12-18: same day, aligned with the design's REST needs R-10 – R-16 (`docs/design/screens.md`), missed at
  first: `GET …/tasks/counts?group_by=` (R-11), filters `assignee` (`me`, `none`, id) and `source` (`platform`,
  repository id), `is_blocked`, `dependencies { blocking, blocked_by }`, `field_ownership` and `lock_reason`
  (R-12), history `changes` as `[{ field, before, after }]` (R-14). Not here: `created_via` / `accepted_at` /
  the `created_via` filter (agent content, T-064).
