# T-074 — Document viewer editor

**Phase:** 8 — UI · **Release:** R1 · **Status:** blocked (by T-070, T-035) · **Size:** M
**Satisfies:** FR-11.2, FR-11.5, BR-013 · **Depends on:** T-070, T-035 · **Gated by:** —
**Files:** `apps/web/src/app/(project)/documents/`

## Goal

Documents can be browsed by category, read, edited (native ones), compared across versions and restored; generated and agent-generated content carries a visible badge.

## Acceptance

- [ ] Diff view between any two versions
- [ ] Badge for `generated` / `agent` origin on list and detail
- [ ] Tests: `tests/e2e/documents.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-17: design (T-069): [S-10 list and viewer](../../design/wireframes/10-documents.html), [editor](../../design/wireframes/10-document-editor.html), [versions and diff](../../design/wireframes/10-document-versions.html); markers in [screens.md](../../design/screens.md) §2; REST needs R-17, R-22–R-24; OQ-049.
