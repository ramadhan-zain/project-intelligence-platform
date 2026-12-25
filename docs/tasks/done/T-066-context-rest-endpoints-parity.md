# T-066 — Context rest endpoints parity

**Phase:** 4 — Services / API · **Release:** R3 · **Status:** done 2026-12-25 · **Size:** S
**Satisfies:** FR-8.4, NFR-11 · **Depends on:** T-060 · **Gated by:** —
**Files:** `apps/api/src/routes/context.ts`

## Goal

Every MCP read tool has a REST equivalent under `/api/projects/:projectId/context/*`, so MCP is not the only machine interface.

## Acceptance

- [x] Parity test: same inputs → same payload via REST and MCP
- [x] OpenAPI snapshot updated
- [x] Tests: `tests/integration/context/parity.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-25: routes in `packages/contracts/src/api/context.ts` (`CONTEXT_ROUTES`, answer schemas of the context
  engine) and `apps/api/src/routes/context.ts`. The MCP read handlers moved to
  `apps/api/src/services/context/tools.ts` (`contextTools`), now called by both MCP and REST, so payloads and cache
  entries are shared (OQ-148); REST checks that an entity named by id belongs to the path's project. New error
  `ambiguous` (409). REST contract 1.20, OpenAPI regenerated. Tests: `tests/integration/context/parity.test.ts`
  (15: every route against its tool with token and session, answer equal to its schema's parse, cross-project 404,
  ambiguous, validation, 401); the isolation suite covers the nine routes and Bravo's entities through Alpha's
  project path.
