# T-033 — Repository registration api

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** S
**Satisfies:** FR-1.6, FR-1.7 · **Depends on:** T-032 · **Gated by:** —
**Files:** `apps/api/src/routes/repositories.ts`

## Goal

Several repositories can be registered to one project with provider, external id, URL and default branch; integration status and last sync are read-only to clients.

## Acceptance

- [x] Two repositories with different providers / structures on one project
- [x] Duplicate registration of the same external repository refused
- [x] Tests: `tests/integration/api/repositories.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: started; T-032 (the blocker) is done. Proposed and assumed OQ-075 (one repository once per
  organization, case-insensitive), OQ-076 (`owner/name`, URL, branch rules, `name` in responses), OQ-077 (edit and
  remove move to T-072). `github` is the only provider (OQ-042), so "different providers / structures" is tested
  as two GitHub repositories on one project; directory structures and task conventions are adapter configuration
  (T-046, T-047, R2).
- 2026-12-18: done. `GET`/`POST /api/projects/:projectId/repositories` (contracts `repositories.ts`, data layer
  `listRepositories` / `registerRepository`, route `apps/api/src/routes/repositories.ts`). Duplicate check is
  org-wide and case-insensitive under a transaction advisory lock; the per-project unique key stays as the last
  guard; no migration. Provider and integration status enums moved to `@pip/contracts`, reused by the schema.
  URL stored as `https://github.com/<external_id>`. New error code `already_registered`; REST contract 1.5.
  OQ-075–OQ-077 stay `assumed` until the PO confirms. Follow-up: edit and remove in T-072 (OQ-077).
