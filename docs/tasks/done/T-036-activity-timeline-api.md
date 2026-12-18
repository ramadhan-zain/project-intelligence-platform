# T-036 — Activity timeline api

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** S
**Satisfies:** FR-1.8 · **Depends on:** T-024 · **Gated by:** —
**Files:** `apps/api/src/routes/activity.ts`

## Goal

A project's activity timeline is served newest first with cursor pagination and filters by repository, entity type and date range.

## Acceptance

- [x] Filters and cursor verified on seeded events
- [x] Only events the caller may see are returned
- [x] Tests: `tests/integration/api/activity.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: done. `packages/db/src/activity.ts` (`listProjectActivity`, one query joining repository, sync result
  and the platform task or document by source and external id), contract `packages/contracts/src/api/activity.ts`
  (REST contract 1.10, R-25), route `apps/api/src/routes/activity.ts`. Keyset cursor on (`occurred_at`, id)
  instead of the offset cursor, so events arriving while someone reads older pages shift nothing (OQ-100).
  Actor derived from the source and summary from the payload, as events carry neither (OQ-099). Follow-ups: a
  real user on manual / CLI events needs the event intake to record it (T-037); share-derived readers join with
  T-082.
