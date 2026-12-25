# T-061 — Context caching and invalidation

**Phase:** 4 — Services / API · **Release:** R3 · **Status:** done 2026-12-25 · **Size:** M
**Satisfies:** FR-7.8, NFR-4 · **Depends on:** T-060 · **Gated by:** —
**Files:** `apps/api/src/services/context/cache.ts`

## Goal

Context responses are cached in PostgreSQL keyed by query and input record versions, and invalidated by the events that change those records.

## Acceptance

- [x] Second identical call served from cache
- [x] Task update invalidates affected entries only
- [x] Cache entries never cross organizations
- [x] Tests: `tests/integration/context/cache.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-25: `apps/api/src/services/context/cache.ts` (`cachedContext`, `CONTEXT_OPERATIONS`, 5-minute TTL),
  storage in `packages/db/src/context-cache.ts`, tables `context_cache` and `context_versions`, statement
  triggers on every table of `CONTEXT_KIND_TABLES` plus `projects` (migration 0025). Keyed by operation, input
  hash and caller standing; valid while the versions of the kinds the operation reads are unchanged (OQ-147).
  The MCP read tools go through it. Tests: `tests/integration/context/cache.test.ts` (12): hit, key
  normalization, TTL, standing, task update invalidating task answers only, document update, rollback, trigger
  coverage of every project table, organization isolation, MCP end to end. The isolation suite covers both new
  tables automatically. Follow-up: T-066 uses `cachedContext` for the REST context endpoints.
