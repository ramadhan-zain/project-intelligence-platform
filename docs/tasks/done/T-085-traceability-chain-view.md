# T-085 — Traceability chain view

**Phase:** 8 — UI · **Release:** R4 · **Status:** done 2026-12-30 · **Size:** L
**Satisfies:** FR-5.10 · **Depends on:** T-080, T-084, T-044 · **Gated by:** —
**Files:** `apps/web/src/app/[orgSlug]/p/[projectId]/requirements/[requirementId]/trace/`,
`apps/web/src/components/requirements/requirement-trace.tsx`, `packages/domain/src/traceability.ts`,
`packages/contracts/src/api/requirements.ts`, `apps/api/src/routes/requirements.ts`, `packages/db/src/documents.ts`

## Goal

Each requirement shows its chain: design specification (OQ-031) → tasks → branches / PRs → merged → QA results → client acceptance, with gaps highlighted.

## Acceptance

OQ-184 – OQ-187 (assumed): what fills the specification step, the specification link API, step states and gaps,
who sees the chain.


- [x] Chain renders from seed data with every link type
- [x] Missing link shown as a gap, not hidden
- [x] Tests: `tests/e2e/traceability.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-30: `GET /api/requirements/:id/trace` with states from `traceChain` (@pip/domain); specification links
  `PUT`/`DELETE …/specifications/:documentId` (nothing wrote `document_links` before); *Traceability* page linked
  from the requirement. Tests: `tests/unit/domain/traceability.test.ts`, `tests/integration/api/traceability.test.ts`,
  isolation suite rows, `tests/e2e/traceability.spec.ts`. REST contract 1.31.
- 2026-12-30: closed. Unit 719 passed, integration 749 passed, Playwright `traceability` + `requirements` 2 passed,
  lint clean, `tools/trace.py` 189 / 189. OQ-184 – OQ-187 stay `assumed` (no D-nnn), as for earlier R4 tasks. No
  follow-up task: the portal shows no chain in R4 (OQ-187); a document's own page does not list the requirements
  it specifies.
