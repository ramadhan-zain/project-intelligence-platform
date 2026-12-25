# T-060 — Context engine service

**Phase:** 4 — Services / API · **Release:** R3 · **Status:** done 2026-12-25 · **Size:** L
**Satisfies:** FR-7.1, FR-7.2, FR-7.3, FR-7.4, NFR-5 · **Depends on:** T-022, T-023, T-025 · **Gated by:** —
**Files:** `apps/api/src/services/context/`

## Goal

A context engine assembles minimal, structured context (project overview, repository context, tasks, activity, related requirements, decisions, conventions, deployment docs) from records only, with every filter of FR-7.4 and the caller's permissions.

## Acceptance

- [x] Each FR-7.3 operation implemented as a service function used by REST and MCP
- [x] Responses size-bounded (limits, summaries of lists, document refs instead of full bodies by default)
- [x] No LLM call and no provider-specific code in the module
- [x] Tests: `tests/integration/context/context-engine.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-25: `apps/api/src/services/context/index.ts` (exported as `@pip/api/context` for apps/mcp, T-063), queries
  new to it in `packages/db/src/context.ts` (`listDecisions`, `listTaskRequirements`); the rest reuses the task,
  document, activity, milestone and repository reads, so the same grants and private-document rule apply. Bounds,
  provenance, grants and the requirement relation: OQ-140. REST routes are T-066, caching T-061. "No LLM / no
  provider" is the dependency-cruiser rule `context-engine-provider-free`.
