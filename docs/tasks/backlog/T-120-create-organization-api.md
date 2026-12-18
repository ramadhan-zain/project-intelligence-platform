# T-120 — Create organization api

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** ready · **Size:** S
**Satisfies:** FR-1.1 · **Depends on:** T-031 · **Gated by:** —
**Files:** `apps/api/src/routes/organizations.ts`, `packages/db/src/organizations.ts`, `packages/contracts/src/api/`

## Goal

A signed-in user creates another organization and becomes its owner (`POST /api/organizations`, REST contract
1.3); the first organization still comes with sign-up (OQ-055).

## Acceptance

- [ ] `POST /api/organizations` `{ name, slug? }` creates the organization and the caller's active owner membership in one transaction; slug follows OQ-069 (`409 slug_taken`, malformed → `400 validation_failed`)
- [ ] Unauthenticated → `401`; creation audited with `recordAudit` (`organization.created`)
- [ ] Tests: `tests/integration/api/organizations.test.ts`

## Notes

- 2026-12-18: split from T-031, which built R-03 / R-04 but not organization creation.
