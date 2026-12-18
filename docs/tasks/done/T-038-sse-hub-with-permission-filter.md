# T-038 — Sse hub with permission filter

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** M
**Satisfies:** FR-9.10, FR-9.13, FR-9.14, NFR-17 · **Depends on:** T-024, T-017 · **Gated by:** —
**Files:** `apps/api/src/sse/`

## Goal

The API streams project changes over SSE, fed by PostgreSQL LISTEN/NOTIFY, and sends each subscriber only changes they may read right now.

## Acceptance

- [x] Change committed by the worker reaches a subscribed client within 2 s locally
- [x] Subscriber without access to the project receives nothing
- [x] Revoking membership stops delivery without reconnect (checked per message or on revocation event)
- [x] Tests: `tests/integration/api/sse.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: OQ-081–OQ-085 added (assumed). No writer emits changes yet: `notifyProjectChange` is in
  `packages/db/src/realtime.ts` for T-051 (worker) and later API writes (T-034, T-035) to call in their
  transactions; the test uses a system `withTenant` transaction as the worker. A `document.published` for a
  deleted document reaches nobody (the document's visibility can no longer be checked).
- 2026-12-18: `make lint` needs Node 22 or 24 for dependency-cruiser (Node 23 refused); T-118 pins Node.
- 2026-12-18: closed. Built: `ProjectChange` / `ProjectChangeNotice` and the stream route in
  `packages/contracts/src/api/events.ts` (`RouteDef.stream`, OpenAPI `text/event-stream`, typed client refuses
  it); `notifyProjectChange`, `isSessionActive`, `getDocumentAccess` in `packages/db`; `ChangeHub` (one LISTEN
  per process, lazy start, retried after a failed start) and the stream route in `apps/api/src/sse/`. Each
  message is checked per subscriber in order (session, `requireProject`, entity read action). Follow-ups noted
  in T-051, T-034, T-035 (call `notifyProjectChange`); T-070 consumes the stream. No D-nnn: OQ-081–OQ-085 stay
  assumed.
