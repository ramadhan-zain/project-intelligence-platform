# T-053 — Incremental and scheduled sync

**Phase:** 6 — Workers / background · **Release:** R2 · **Status:** done 2026-12-25 · **Size:** M
**Satisfies:** FR-3.16, FR-3.8 · **Depends on:** T-052 · **Gated by:** —
**Files:** `apps/worker/src/sync/incremental.ts`, `apps/worker/src/sync/schedule.ts`

## Goal

Pushes trigger incremental sync of changed sources only, and a scheduled consistency pull (OQ-017) reconciles drift in hybrid mode.

## Acceptance

- [x] Push changing one doc re-reads only that doc
- [x] Scheduled run detects a change missed by webhooks and applies it
- [x] Hybrid is the default mode for new integrations
- [x] Tests: `tests/integration/worker/incremental-sync.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-23: from T-045: the GitHub mock's compare knows only the head (`identical`, else 404); give it a second
  commit (e.g. two folders per repository) when the incremental sync reads compare.
- 2026-12-25: run kind `incremental` (migration 0021); `apps/worker/src/sync/incremental.ts` (base = last succeeded
  run's head, compare through the reader, task file only when listed), `apps/worker/src/sync/schedule.ts` (maintenance
  job every 6 h; `startRetention` now runs any maintenance job by name). Pushes to the default branch queue it from
  the webhook route. The mock got `history` (earlier commits as folders) for compare. `.project-sync.yaml` is read on
  every run, so "only that doc" means the configuration and the changed document (OQ-139).
