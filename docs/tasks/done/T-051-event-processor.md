# T-051 — Event processor

**Phase:** 6 — Workers / background · **Release:** R2 · **Status:** done 2026-12-20 · **Size:** L
**Satisfies:** FR-2.1, FR-2.14, FR-9.1, FR-9.8, FR-9.9, BR-006, AC-5, AC-6, AC-8 · **Depends on:** T-050, T-016, T-022 · **Gated by:** —
**Files:** `apps/worker/src/processors/events.ts`

## Goal

The event processor normalizes each stored event, resolves authority per field, writes records and version rows in one transaction, records the sync result, and notifies SSE — with no LLM call.

## Acceptance

- [x] Task event from an adapter creates / updates the canonical task with source reference
- [x] Duplicate or replayed events produce no duplicate tasks or activity
- [x] Conflicts recorded and listed for review; nothing discarded
- [x] Every processed event has exactly one sync result row
- [x] Tests: `tests/integration/worker/event-processor.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-11-30: write tasks only through `createTask` / `updateTask` (`packages/db/src/tasks.ts`, T-022). `tasks` has no column for an external assignee id or `parent_task_id` (adapter-contract.md); decide here whether to add them. A patch that only changes `source_version` writes a version row.
- 2026-12-18: from T-038: queue the realtime change with `notifyProjectChange(tx, notice)` (`@pip/db`) in the same transaction as the write (every applied task, pull request, document or milestone change); PostgreSQL delivers it on commit only (OQ-081).
- 2026-12-20: `apps/worker/src/processors/events.ts` loads the stored event, checks its payload against its
  `(event_type, schema_version)` schema, reads the integration's authority overrides (OQ-090) and runs the
  processor of its type; `processors/tasks.ts` applies `task.created/updated/deleted` through `resolveChange`,
  `createTask` / `updateTask` (version row with `event_id`) and `notifyProjectChange` (`task.changed`), all in the
  job's tenant transaction with the event's `sync_results` row. Migration `0015_event_processing`: table
  `sync_conflicts` (OQ-111), `task_versions.event_id` (OQ-112), `tasks.assignee_external_id` /
  `parent_external_id` (OQ-113). Deletion = status `cancelled` (OQ-114); other event types `skipped` until their
  tasks (OQ-115). `source` and `updated_at` of a payload are provenance, not resolved: they are written with the
  fields that apply. `source_version` stays null: the canonical `source` has no version field. An event already
  processed is not run again (advisory lock per event, then its sync result); a dead-lettered job writes `failed`
  and its replay replaces it (`runtime/runner.ts`). Events with no integration act on platform-native tasks,
  whose owner is the platform: a `manual` event changing one is a `not_owner` conflict.
  Checks: `make lint` clean, unit 522 + web 4 passed, integration 398 passed (25 files).
- 2026-12-20: closed. `make lint` clean, unit 522 + web 4 passed, integration 398 passed (25 files), trace
  189/189. No D-nnn: OQ-111 – OQ-115 stay `assumed`. Follow-up T-121 (conflict review API and resolve).
  Unblocked: T-057, T-086, T-103, T-096, T-097 now ready; T-041, T-042, T-095 wait for T-040 only, T-055 for
  T-053, T-087 for T-080, T-104 for T-004. Handler hooks noted on T-041, T-042, T-047, T-048, T-057, T-103.
