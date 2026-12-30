# T-125 — Documentation sources screen

**Phase:** 8 — UI · **Release:** R5 · **Status:** done 2026-12-30 · **Size:** S
**Satisfies:** FR-11.7 · **Depends on:** T-097 · **Gated by:** —
**Files:** `apps/web/src/components/projects/project-settings.tsx`, `apps/web/src/components/projects/documentation-sources.tsx`

## Goal

Project managers list, add and remove a project's Notion sources from project settings, with each source's status
and last error, instead of through the API alone (OQ-175).

## Acceptance

- [x] Settings lists sources with status, last read and last error
- [x] Add dialog: name, token (write-only), pages, databases, categories per parent id
- [x] Remove with a confirm saying its documents stay
- [x] Tests: `tests/e2e/project-settings.spec.ts`

## Notes

- 2026-12-30: created by T-097 close. The API is `/api/projects/:projectId/documentation-sources` (REST 1.28).
- 2026-12-30: project settings has a *Documentation* tab (`/settings/documentation`,
  `components/projects/documentation-sources.tsx`, S-07a in `docs/design/screens.md`): owners, admins and managers
  see each Notion source with how many pages and databases it reads, its status (not read yet / reading / error)
  with the last error, and the last read time; others are told only managers manage sources. The add dialog takes
  name, a write-only token (password field, never shown again), pages and databases one per line as pasted Notion
  links or ids (the last 32-hex id of each line, dashed or not), and categories as `<id> <category>` per line,
  checked in the browser before sending. Remove confirms that its documents stay. The dialog scrolls when its
  error pushes it past the viewport. e2e also fixed a race in the T-126 time zone test (it chose before the
  organization loaded).
