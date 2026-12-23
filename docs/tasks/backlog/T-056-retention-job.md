# T-056 — Retention job

**Phase:** 6 — Workers / background · **Release:** R2 · **Status:** ready · **Size:** S
**Satisfies:** NFR-14 · **Depends on:** T-050 · **Gated by:** —
**Files:** `apps/worker/src/jobs/retention.ts`

## Goal

A daily job applies the retention periods of OQ-023: drops raw payloads after the period (metadata kept) and prunes audit rows past their period.

## Acceptance

- [ ] Periods read from configuration, defaults from OQ-023
- [ ] Job logs counts; dry-run mode available
- [ ] Tests: `tests/integration/worker/retention.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-11-30: `audit_log` is append-only for `pip_app` (T-024): pruning needs an owner-run job or a narrow `SECURITY DEFINER` function. Dropping a raw payload is `project_events.payload = null`; the app role may do that.
- 2026-12-23: T-054 adds `sync_runs` (one row per sync, diagnostics as jsonb), kept forever until this job gives it a
  period; health reads only the 10 latest runs per integration.
