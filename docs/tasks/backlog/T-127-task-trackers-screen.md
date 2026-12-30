# T-127 — Task trackers screen

**Phase:** 8 — UI · **Release:** R5 · **Status:** ready · **Size:** S
**Satisfies:** FR-13.1 · **Depends on:** T-124 · **Gated by:** —
**Files:** `apps/web/src/components/projects/task-trackers.tsx`, `apps/web/src/components/projects/project-settings.tsx`

## Goal

Project managers set, replace and remove the project's Linear and Jira credentials from project settings instead of
through the API alone (OQ-188), as the documentation sources screen does for Notion (T-125).

## Acceptance

- [ ] Settings lists Linear and Jira with whether credentials are set, the Jira site and email, and when they changed
- [ ] Set dialog: Linear token; Jira site, email and token (write-only, never shown again)
- [ ] Remove with a confirm saying the tasks already read stay and the next sync reports the credentials missing
- [ ] Tests: `tests/e2e/project-settings.spec.ts`

## Notes

- 2026-12-30: created by T-124 close. The API is `/api/projects/:projectId/task-trackers[/:provider]` (REST 1.32).
