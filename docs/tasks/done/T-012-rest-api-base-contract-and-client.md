# T-012 — Rest api base contract and client

**Phase:** 1 — Contracts · **Release:** R1 · **Status:** done 2026-12-17 · **Size:** M
**Satisfies:** FR-8.4 · **Depends on:** T-069 · **Gated by:** —
**Files:** `packages/contracts/src/api/`, `packages/contracts/src/client.ts`, `apps/api/src/openapi.ts`

## Goal

The REST conventions (error shape, pagination, auth headers) and a typed client exist in `packages/contracts`, and the API generates an OpenAPI document whose snapshot is checked in review.

## Acceptance

- [x] Error and list envelopes defined once and used by the API's error handler
- [x] Typed client calls `/health` and one list route with correct types
- [x] `openapi.json` snapshot test fails when a route schema changes; contract doc frozen at 1.0 (T-012)
- [x] Tests: `tests/unit/contracts/client.test.ts`, `tests/contract/openapi.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-15: now depends on T-069; read the "REST needs" table in `docs/design/screens.md` before shaping list envelopes, filters and pagination.
- 2026-12-17: routes are defined once as data (`defineRoute` in `packages/contracts/src/api/`); the API
  validates with the route's Zod schemas (`apps/api/src/routes.ts`), `apps/api/src/openapi.ts` builds OpenAPI
  3.1 with `z.toJSONSchema`. No `@fastify/swagger` / type-provider dependency. Snapshot `apps/api/openapi.json`
  is written by `make schemas`.
- 2026-12-17: the client test uses a test-only list route; T-032 shapes the real project list (R-05).
- 2026-12-17: error codes added beyond the draft: `bad_request` (malformed JSON / content type) and
  `internal` (500, message never leaked). OpenAPI cookie scheme name `session` is a placeholder until T-030.
- 2026-12-17: extra tests `tests/unit/contracts/api.test.ts` (envelopes, list/filter/sort helpers) and
  `tests/unit/api/errors.test.ts` (error handler, `/health` via the contract route).
- 2026-12-17: closed. Checks: `make test` 60 passed (contracts coverage 98.6 %), `make test-integration` 176
  passed, `make lint` clean (run on Node 22; see T-118), trace 189/189. No OQ settled, so no D-nnn. Follow-up:
  T-118 (typecheck tests in CI, pin Node).
