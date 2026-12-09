# T-023 — Schema documents decisions

**Phase:** 3 — Persistence · **Release:** R1 · **Status:** done 2026-12-09 · **Size:** M
**Satisfies:** FR-2.4, FR-2.5, FR-11.4 · **Depends on:** T-021 · **Gated by:** —
**Files:** `packages/db/src/schema/documents.ts`

## Goal

Project documents with version history, visibility and source references, technical decisions, and document links are stored.

## Acceptance

- [x] Every content change creates a `document_versions` row with author / source and commit
- [x] Generated documents flagged `origin = generated` at column level
- [x] Decisions keep source reference and author
- [x] Tests: `tests/integration/db/documents.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-09: OQ-045 added as assumed (origin / format / visibility values, source key, version content, decision authorship, link targets). History is written by `createDocument` / `updateDocument` (`packages/db/src/documents.ts`); T-035 and the document sync (T-052) must use them, since a direct `tx.update(documents)` writes no version row. `0004_documents.sql` has a hand-added `REVOKE UPDATE, DELETE` on `document_versions`, so restore (T-035) appends a version. T-011 should move `DOCUMENT_FORMATS` / `DOCUMENT_VISIBILITIES` from `packages/db/src/schema/documents.ts` to contracts. Not enforced in the schema: a document's `repository_id` matching its integration's repository, `private` visibility (API, T-035), and `document_links` targets existing (polymorphic, checked by the service).
- 2026-12-09: closed. `make lint` clean, unit 15 passed, integration 160 passed (37 new), fresh-database migration verified, trace 189/189. OQ-045 stays assumed, no D-number. Follow-ups noted on T-011, T-035 and T-052. Unblocked T-035; T-060 now waits only for T-025.
