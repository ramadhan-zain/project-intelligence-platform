# T-055 — Sync recovery

**Phase:** 6 — Workers / background · **Release:** R2 · **Status:** done 2026-12-25 · **Size:** M
**Satisfies:** FR-3.20, AC-7 · **Depends on:** T-051, T-053 · **Gated by:** —
**Files:** `apps/worker/src/sync/recovery.ts`

## Goal

After Redis, GitHub or database outages, synchronization recovers without loss or duplication: events stored but not processed are re-enqueued, interrupted sync runs resume.

## Acceptance

- [x] Kill worker mid-batch → restart → every stored event processed exactly once
- [x] Redis down at intake → events kept as `pending_enqueue`, re-enqueued on recovery
- [x] Tests: `tests/integration/worker/recovery.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-25: `apps/worker/src/sync/recovery.ts` (`runRecovery`, `eventQueueProducer`), scheduled every 5 minutes
  as maintenance job `sync-recovery` in `apps/worker/src/index.ts`; reads `listUnprocessedEvents` and
  `listStalledInitialSyncs` (`packages/db/src/recovery.ts`); index `project_events_organization_created_idx`
  (migration `0022_sync_recovery.sql`). Thresholds and limits: OQ-144. `startQueueWorker` takes `stall`
  (BullMQ lock / stalled timings) so the test can take a dead worker's job back in a second; production keeps the
  defaults. The kill test cuts worker A's Redis connection while its transaction is open on the third of six
  events; worker B finishes all six, one sync result and one task version each. Redis-down intake goes through the
  GitHub webhook route with a failing enqueue (`createGitWorld(..., { enqueueFails })`). Fault injection at
  scale: T-105.
