# T-054 — Full resync diagnostics health

**Phase:** 6 — Workers / background · **Release:** R2 · **Status:** done 2026-12-23 · **Size:** M
**Satisfies:** FR-3.17, FR-3.18, FR-3.19 · **Depends on:** T-052 · **Gated by:** —
**Files:** `apps/worker/src/sync/full.ts`, `apps/api/src/routes/integration-health.ts`

## Goal

Admins can trigger a full resync; each integration exposes health (`ok` / `degraded` / `down`), last runs, errors, warnings and the adapter version it runs.

## Acceptance

- [x] Full resync reconciles and marks removed source items without deleting history
- [x] Diagnostics list unmapped statuses and unparseable entries
- [x] Adapter version stored per integration and shown
- [x] Tests: `tests/integration/worker/full-resync.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-23: from T-052: `runInitialSync` returns `diagnostics` (area, code, severity, path) and `task_sources` but
  stores neither; removed documents (`removed`) and decisions whose file is gone (`superseded`) are left untouched;
  a failed sync leaves the integration status as it was. All three are this task's (OQ-125, OQ-128).
- 2026-12-23: OQ-130–OQ-134 (assumed). Full resync = `sync` job `{ kind: "full" }` (`apps/worker/src/sync/full.ts`,
  engine shared with the initial sync in `initial.ts`, handler and failed-run hook in `job.ts`). Gone from the
  source: task → `task.deleted` event (cancelled, history kept); document / decision → `source_removed_at`, cleared
  when the file is back; a file-level task error removes nothing. Every run in `sync_runs` (migration `0017`, which
  also adds `app.find_repository_scope`); a job dead-lettered for good → failed run + integration `error` (runtime
  `onDeadLetter` hook). Health derived in `packages/domain/src/integration-health.ts`. Routes in
  `apps/api/src/routes/integration-health.ts`: `POST /api/repositories/:repositoryId/sync` (202, audited
  `integration.sync_requested`, 409 `no_integration` / `integration_paused`, 503 `unavailable`) and
  `GET …/health`; REST contract 1.15. `BUILT_IN_ADAPTER_VERSION` = 1.0.0 recorded per run and on the integration.
  Tests: `tests/integration/worker/full-resync.test.ts`, `tests/integration/api/integration-health.test.ts`,
  `tests/unit/domain/integration-health.test.ts`; audit coverage test extended. **Not here:** the screen (T-072),
  the GitHub reader (T-040, until then production sync jobs are refused and show as failed runs), scheduled pulls
  (T-053), retention of `sync_runs` (T-056).
- 2026-12-23: closed. Checks: `make lint` pass; `make test` 595 + 4 (web) passed, coverage 98.15 % statements;
  `make test-integration` 461 passed in 30 files; `tools/trace.py` 189/189. No D-nnn: OQ-130–OQ-134 stay `assumed`.
  Follow-ups recorded on T-056 (`sync_runs` retention) and T-072 (now ready: health and resync routes exist).
