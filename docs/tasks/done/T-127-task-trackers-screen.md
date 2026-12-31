# T-127 — Task trackers screen

**Phase:** 8 — UI · **Release:** R5 · **Status:** done 2026-12-30 · **Size:** S
**Satisfies:** FR-13.1 · **Depends on:** T-124 · **Gated by:** —
**Files:** `apps/web/src/components/projects/task-trackers.tsx`, `apps/web/src/components/projects/project-settings.tsx`

## Goal

Project managers set, replace and remove the project's Linear and Jira credentials from project settings instead of
through the API alone (OQ-188), as the documentation sources screen does for Notion (T-125).

## Acceptance

- [x] Settings lists Linear and Jira with whether credentials are set, the Jira site and email, and when they changed
- [x] Set dialog: Linear token; Jira site, email and token (write-only, never shown again)
- [x] Remove with a confirm saying the tasks already read stay and the next sync reports the credentials missing
- [x] Tests: `tests/e2e/project-settings.spec.ts`

## Notes

- 2026-12-30: created by T-124 close. The API is `/api/projects/:projectId/task-trackers[/:provider]` (REST 1.32).
- 2026-12-30: closed. New settings tab `…/settings/task-trackers` (`task-trackers.tsx`, S-07b in screens.md): both
  trackers always listed with credentials set or not, Jira site and email, changed time and webhook on/off; set /
  replace dialog per provider (write-only token), remove confirm. It also carries T-128's _Webhook_ dialog (the URL
  to register and a write-only signing secret, turn off), since T-128 settled the secret as pasted by a manager
  (OQ-189). e2e: 19/19 (`project-settings.spec.ts` 3/3).
