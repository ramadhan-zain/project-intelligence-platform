# T-056 — Retention job

**Phase:** 6 — Workers / background · **Release:** R2 · **Status:** done 2026-12-23 · **Size:** S
**Satisfies:** NFR-14 · **Depends on:** T-050 · **Gated by:** —
**Files:** `apps/worker/src/jobs/retention.ts`, `packages/db/src/retention.ts`, `packages/db/migrations/0018_retention.sql`

## Goal

A daily job applies the retention periods of OQ-023: drops raw payloads after the period (metadata kept) and prunes audit rows past their period.

## Acceptance

- [x] Periods read from configuration, defaults from OQ-023
- [x] Job logs counts; dry-run mode available
- [x] Tests: `tests/integration/worker/retention.test.ts`; config `tests/unit/worker/retention-config.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-11-30: `audit_log` is append-only for `pip_app` (T-024): pruning needs an owner-run job or a narrow `SECURITY DEFINER` function. Dropping a raw payload is `project_events.payload = null`; the app role may do that.
- 2026-12-23: T-054 adds `sync_runs` (one row per sync, diagnostics as jsonb), kept forever until this job gives it a
  period; health reads only the 10 latest runs per integration.
- 2026-12-23: done (OQ-135). Daily at 03:30 UTC on a new `maintenance` queue (BullMQ job scheduler); the job carries
  no organization, lists ids through `app.maintenance_organization_ids()` (SECURITY DEFINER, ids only) and runs
  `applyRetention` in each tenant context. Payloads past 180 days → `null`, unless an unreplayed dead letter points at
  the event; audit entries past 730 days pruned through `app.prune_audit_log` (SECURITY DEFINER, current tenant only,
  refuses a cut-off under one year); sync runs past 180 days pruned except each integration's latest 10. Periods from
  `RETENTION_PAYLOAD_DAYS`, `RETENTION_AUDIT_DAYS`, `RETENTION_SYNC_RUN_DAYS`; `RETENTION_DRY_RUN=true` counts only.
  A bad value stops the worker at start. One failing organization is logged and skipped, then the job throws for a
  retry (passes are idempotent). Migration `0018_retention` (functions only). Follow-up: when T-004 confirms the
  NFR-14 periods, change the defaults if they differ.
