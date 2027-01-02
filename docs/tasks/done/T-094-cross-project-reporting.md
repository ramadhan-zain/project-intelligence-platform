# T-094 — Cross project reporting

**Phase:** 8 — UI · **Release:** R5 · **Status:** done 2027-01-02 · **Size:** L
**Satisfies:** FR-12.5, AC-25 · **Depends on:** T-087, T-088 · **Gated by:** —
**Files:** `apps/web/src/app/[orgSlug]/reports/`

## Goal

Management views reports across all projects they are authorized for, never including projects outside their grants.

## Acceptance

- [x] Report for a manager with access to 2 of 3 projects shows exactly those 2
- [x] Tests: `tests/e2e/cross-project-reports.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2027-01-02: started. The `(org)` route group named at bootstrap does not exist (as T-088 found); the page is
  `[orgSlug]/reports`. OQ-194 – OQ-197 recorded (PO accepted the proposals): who sees the reports (as OQ-190, and
  each only if readable as a document), which documents are listed (the six FR-12.3 reports, not the FR-11.6 living
  documents), filters / order / paging, no organization-wide report. S-15 and R-28 written in
  `docs/design/screens.md`; REST contract 1.37 replaces the `/api/reports/*` placeholder.
- 2027-01-02: built. `GET /api/organizations/:orgId/reports` (contract `packages/contracts/src/api/reports.ts`,
  route `apps/api/src/routes/reports.ts`, query `listReports` in `packages/db/src/reports.ts`); per-project reach
  through `reachOf` of the documents route. `REPORT_TYPES` now lives in `packages/contracts` and the worker takes it
  from there. Screen `[orgSlug]/reports` (`apps/web/src/components/reports/reports-view.tsx`), *Reports* in the
  organization navigation after *Management*. Tests: integration `tests/integration/api/reports.test.ts` (4) and the
  route in `security/isolation.test.ts`; e2e `tests/e2e/cross-project-reports.spec.ts` (reports written by SQL, as
  `documents.spec.ts`, so it needs `DATABASE_MIGRATION_URL`). Checks: lint clean, typecheck clean, unit 724 + web 4,
  integration reports + isolation 20 / 20. Left: e2e on a rebuilt dev stack, full integration run.
- 2027-01-02: e2e on the rebuilt dev stack: `cross-project-reports.spec.ts` green, full e2e 23 / 23; full
  integration 785 / 785.
- 2027-01-02: closed. Built: `GET /api/organizations/:orgId/reports` (R-28, REST 1.37) and the S-15 reports page at
  `/:orgSlug/reports`, *Reports* in the organization navigation. Choices: OQ-194 – OQ-197 (visibility as OQ-190 plus
  document readability, the six FR-12.3 reports only, filters / order / paging, no organization-wide report), all
  assumed, no D-nnn. `REPORT_TYPES` moved to `packages/contracts` (worker and db read it there). Not done: the screen
  filters one project and one type at a time (the API takes several); no follow-up task. Pre-existing drift left as
  T-088 found it: `REST_API_CONTRACT_VERSION` in `packages/contracts` still reads 1.31.0. Close checks: lint clean,
  typecheck clean, unit 724 + web 4, integration 785, e2e 23 on a rebuilt dev stack, trace 189 / 189.
