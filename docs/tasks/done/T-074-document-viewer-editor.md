# T-074 — Document viewer editor

**Phase:** 8 — UI · **Release:** R1 · **Status:** done 2026-12-19 · **Size:** M
**Satisfies:** FR-11.2, FR-11.5, BR-013 · **Depends on:** T-070, T-035 · **Gated by:** —
**Files:** `apps/web/src/app/(project)/documents/`

## Goal

Documents can be browsed by category, read, edited (native ones), compared across versions and restored; generated and agent-generated content carries a visible badge.

## Acceptance

- [x] Diff view between any two versions
- [x] Badge for `generated` / `agent` origin on list and detail
- [x] Tests: `tests/e2e/documents.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-17: design (T-069): [S-10 list and viewer](../../design/wireframes/10-documents.html), [editor](../../design/wireframes/10-document-editor.html), [versions and diff](../../design/wireframes/10-document-versions.html); markers in [screens.md](../../design/screens.md) §2; REST needs R-17, R-22–R-24; OQ-049.
- 2026-12-19: done. Routes `…/docs` (category rail, origin checkboxes, repository incl. "on the platform", title
  search; all in the query string; 50 at a time; *New document* dialog for `document.write`), `…/docs/:docId`
  (reader: markers, source path and commit, "edit at source" for synchronized documents, generated content on a
  dashed hatched panel "Derived by … — not a source document"), `…/docs/:docId/edit` (OQ-049 Markdown textarea
  with Write / Preview, category, visibility, `If-Match`; a conflict keeps the draft and offers compare or save
  over; unsaved changes ask before leaving), `…/docs/:docId/versions` (pick any two versions, side by side or
  inline; removed lines "−" struck through, added "+" bold; restore of native documents with confirmation).
  Markers per screens.md §2: source badge, `Agent`, `Generated · <generator>`, private lock, as text. Markdown
  via `react-markdown` + `remark-gfm` (raw HTML not rendered). The API now also reports `document.write` in the
  project's `permissions`. Not done: the change note (no column yet, T-035 note) and Agent *Accept* (T-064).
  Test `tests/e2e/documents.spec.ts` (generated and agent documents written as the owner role until their
  writers exist), passed against `make dev-up`. Repeated local e2e runs within a minute can hit the auth rate
  limit (10 per route per minute, OQ-058); one run stays under it.
