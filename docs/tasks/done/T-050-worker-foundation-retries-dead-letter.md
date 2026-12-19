# T-050 — Worker foundation retries dead letter

**Phase:** 6 — Workers / background · **Release:** R1 · **Status:** done 2026-12-19 · **Size:** M
**Satisfies:** FR-9.11, FR-9.12, NFR-10 · **Depends on:** T-024 · **Gated by:** —
**Files:** `apps/worker/src/runtime/`

## Goal

The worker runs BullMQ queues with a tenant-scoped job runner (every job runs inside `withTenant`), exponential-backoff retries, a dead-letter table and a replay command.

## Acceptance

- [x] Job without `organization_id` refused
- [x] Job failing N times lands in `dead_letter_events` with error; `make replay-dead-letters` re-enqueues
- [x] Permission checks in jobs use the same evaluator as the API
- [x] Tests: `tests/integration/worker/runtime.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-19: done. `apps/worker/src/runtime/`: `tenantProcessor` / `startQueueWorker` run every job inside
  `withTenant` for its `organization_id` (and `user_id`, if any); a job without a valid one fails with
  `JobRefusedError` (unrecoverable: not retried, no dead letter, since the table needs an organization).
  Retry policy `JOB_RETRY` in `@pip/contracts` (5 attempts, exponential from 2 s) so producers (T-037) share it;
  `createQueue` sets it as the default job options. The last failure is stored with `recordDeadLetter` in its own
  tenant transaction (handler work rolled back), keeping `project_id` / `event_id` from the job data, or dropping
  them when they do not resolve. `ctx.authorize` wraps `can` from `@pip/domain` (the API's evaluator) and throws
  `JobForbiddenError` (unrecoverable, dead-lettered). `make replay-dead-letters [ORG=] [QUEUE=]` runs as the owner
  role (like `db:rotate-secrets`), re-enqueues with job id `replay-<dead letter id>` so concurrent runs enqueue
  once, and marks `replayed_at`. Loading a job actor's grants from the database is left to the first job that
  acts for a user (T-051 / T-064). The events queue still only logs until T-051.
