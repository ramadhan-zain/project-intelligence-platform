# T-125 — Documentation sources screen

**Phase:** 8 — UI · **Release:** R5 · **Status:** ready · **Size:** S
**Satisfies:** FR-11.7 · **Depends on:** T-097 · **Gated by:** —
**Files:** `apps/web/src/components/projects/project-settings.tsx`, `apps/web/src/components/projects/documentation-sources.tsx`

## Goal

Project managers list, add and remove a project's Notion sources from project settings, with each source's status
and last error, instead of through the API alone (OQ-175).

## Acceptance

- [ ] Settings lists sources with status, last read and last error
- [ ] Add dialog: name, token (write-only), pages, databases, categories per parent id
- [ ] Remove with a confirm saying its documents stay
- [ ] Tests: `tests/e2e/project-settings.spec.ts`

## Notes

- 2026-12-30: created by T-097 close. The API is `/api/projects/:projectId/documentation-sources` (REST 1.28).
