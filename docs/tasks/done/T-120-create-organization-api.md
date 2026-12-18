# T-120 — Create organization api

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** S
**Satisfies:** FR-1.1 · **Depends on:** T-031 · **Gated by:** —
**Files:** `apps/api/src/routes/organizations.ts`, `packages/db/src/organizations.ts`, `packages/contracts/src/api/`

## Goal

A signed-in user creates another organization and becomes its owner (`POST /api/organizations`, REST contract
1.3); the first organization still comes with sign-up (OQ-055).

## Acceptance

- [x] `POST /api/organizations` `{ name, slug? }` creates the organization and the caller's active owner membership in one transaction; slug follows OQ-069 (`409 slug_taken`, malformed → `400 validation_failed`)
- [x] Unauthenticated → `401`; creation audited with `recordAudit` (`organization.created`)
- [x] Tests: `tests/integration/api/organizations.test.ts`

## Notes

- 2026-12-18: split from T-031, which built R-03 / R-04 but not organization creation.
- 2026-12-18: OQ-078 (assumed): a given slug is used as given, taken → `409 slug_taken`; left out → derived from
  the name with a random suffix if taken, as at sign-up. `insertOrganization` (`packages/db/src/auth.ts`) takes the
  explicit slug; `createOrganization` (`packages/db/src/organizations.ts`) audits in the new organization. REST
  contract 1.6.
- 2026-12-18: closed. Built `POST /api/organizations` (contract, route, `createOrganization`) and 5 integration
  tests. No D-nnn: OQ-078 stays `assumed` for the PO. Follow-up: none; invitation audit gaps stay with T-039.
  Local note: `make lint` needs Node 22 or 24 (dependency-cruiser refuses 23), see T-118.
