# T-105 — Fault injection

**Phase:** 9 — Testing · **Release:** R2 · **Status:** done 2026-12-25 · **Size:** M
**Satisfies:** AC-7 · **Depends on:** T-055 · **Gated by:** —
**Files:** `tests/integration/faults/`

## Goal

Fault-injection tests stop Redis, PostgreSQL, the worker and the GitHub mock mid-sync and prove recovery without loss or duplication.

## Acceptance

- [x] Each fault scenario ends with the same records as a fault-free run
- [x] Tests: `tests/integration/faults/*.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-25: `tests/integration/faults/sync-faults.test.ts` (5) with `proxy.ts`, a TCP proxy whose `cut()` drops
  every connection and refuses new ones until `restore()`, so only the worker under test loses the dependency and
  the rest of the suite (and CI's shared containers) are untouched. Each scenario runs the real `sync` handler
  as a BullMQ job (fast fixed retries, short stall lock) over the GitHub mock and compares tasks, documents,
  decisions, version counts, events and the synced commit with a fault-free run: GitHub cut mid-sync (retried),
  the worker's PostgreSQL cut (transaction rolled back, retried), the worker's Redis cut past the job lock (job
  taken back as stalled), the worker killed (its connections cut for good; a second worker takes the stalled job
  over). Stable over repeated runs (~10 s). A webhook stored while Redis is down is recovered by T-055
  (`tests/integration/worker/recovery.test.ts`), not repeated here.
