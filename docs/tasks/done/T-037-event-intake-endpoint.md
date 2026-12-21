# T-037 — Event intake endpoint

**Phase:** 4 — Services / API · **Release:** R2 · **Status:** done 2026-12-21 · **Size:** M
**Satisfies:** FR-9.3, FR-9.4, FR-9.5, FR-9.6, FR-9.7, FR-3.6, NFR-7 · **Depends on:** T-010, T-024, T-027 · **Gated by:** —
**Files:** `apps/api/src/routes/integration-events.ts`

## Goal

`POST /api/integrations/events` authenticates the integration token, checks scope, validates the envelope, stores the raw event deduplicated and enqueues it, answering per the event contract.

## Acceptance

- [x] Responses 202 / 400 / 401 / 403 / 503 exactly as `event-envelope-contract.md`
- [x] Same event sent twice → stored once, second reported in `duplicates`
- [x] Token for project A cannot post into project B
- [x] Tests: `tests/integration/api/integration-events.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-11-30: store events with `recordEvents` (`packages/db/src/events.ts`, T-024), passing the received body as `rawText`. jsonb refuses `\u0000` in strings: answer 400, not 500. Set `enqueued_at` once enqueued; check that the event's repository is the integration's own (the foreign keys only keep both in one project).
- 2026-12-21: `apps/api/src/routes/integration-events.ts`, registered by `buildServer` under `intake` (not a
  contract route: integration token, and the event contract's error codes, OQ-116). Order: token (401) → JSON and
  `parseEventIntakeBody` (400; `\u0000` anywhere also 400) → organization / project of every event (403) → in one
  tenant transaction, integration `paused` (403, OQ-117) or `repository_id` not the integration's (403, OQ-118),
  then `recordEvents` with the request body as `rawText` and each payload as received → after commit, enqueue
  (`apps/api/src/queue.ts`: worker retry policy, job id = event id) and `markEventsEnqueued`. A failed enqueue
  is logged and still answered 202; a duplicate whose stored copy is unqueued is queued again (OQ-119,
  `listUnqueuedEvents`). The intake scope parses only `application/json`, as a string. PostgreSQL unreachable
  (connection error codes, SQLSTATE 08*, 57P01–03) → 503. `bullmq` added to `apps/api`; its connection has no
  offline queue so a request fails fast while Redis is down. Contracts: event envelope 1.1 and REST 1.13 (docs
  and `openapi.json` version only). Follow-ups: Fastify's 1 MiB body limit applies, so senders with large documents
  (T-046, T-052) may need smaller batches; the recovery job that queues events left unqueued is T-055.
