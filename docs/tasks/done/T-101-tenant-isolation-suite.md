# T-101 — Tenant isolation suite

**Phase:** 9 — Testing · **Release:** R1 · **Status:** done 2026-12-25 · **Size:** M
**Satisfies:** NFR-6, NFR-10, FR-10.2, AC-19, AC-26 · **Depends on:** T-021, T-063, T-050 · **Gated by:** —
**Files:** `tests/integration/security/isolation.test.ts`

## Goal

A suite seeds two organizations and proves no path — REST, MCP, SSE, background jobs, raw SQL as the app role — returns data of the other organization.

## Acceptance

- [x] Every list / get route and MCP tool exercised with a foreign id
- [x] Job with org A context cannot read org B rows
- [x] Suite runs in CI integration job
- [x] Tests: `tests/integration/security/isolation.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-25: `tests/integration/security/isolation.test.ts` (15 tests). Alpha and Bravo seeded the same way
  (API for projects, repositories, tasks, dependency, comment, document, milestone, invitation, token; the owner for
  integration, event, conflict, commit and its task link). REST: every contract route is listed either with Bravo's
  ids and a valid body or with the reason it holds no organization data (account routes, invitation tokens);
  session and write token both get `404` (a token gets `403` on account and accept routes before any lookup), no
  answer holds Bravo's marker text, and Bravo's row count in every tenant table is unchanged. MCP: all 13 tools
  `not_found` (`create_change_request` `unavailable`). SSE: Alpha's stream gets only Alpha's change; a notice for
  Bravo's project cannot be sent from Alpha's scope. Jobs: `tenantProcessor` with Alpha's organization refuses
  Bravo's event and integration (no sync result, no reader asked). SQL: every table with `organization_id` has RLS,
  none is owned by `pip_app`, which neither is superuser nor bypasses RLS; in Alpha's scope no Bravo row is visible,
  updatable or deletable; without a scope no tenant row is visible. Runs in CI's `integration` job
  (`pnpm test:integration` picks up `tests/integration/**`). No isolation gap found.
