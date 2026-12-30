# T-124 — Linear and Jira task adapters

**Phase:** 5 — Integrations · **Release:** R5 · **Status:** done 2026-12-30 · **Size:** L
**Satisfies:** FR-13.1 · **Depends on:** T-096 · **Gated by:** —
**Files:** `apps/worker/src/adapters/linear/`, `apps/worker/src/adapters/jira/`, `apps/worker/src/sync/initial.ts`

## Goal

Linear and Jira can be the task source of a project, as GitHub Issues is (T-096), with the same status mapping.

## Acceptance

- [x] Linear issues sync as tasks with status mapping and `task.deleted` for gone ones
- [x] Jira issues sync as tasks with status mapping and `task.deleted` for gone ones
- [x] Credentials stored encrypted (OQ-175 pattern), never answered
- [x] Tests: `tests/integration/adapters/linear.test.ts`, `tests/integration/adapters/jira.test.ts`

## Notes

- 2026-12-30: created by T-096 close. T-096 built GitHub Issues only (OQ-174); Linear and Jira have no repository
  to hang off, so they likely need a project-level source like `documentation_sources` (OQ-175).
- 2026-12-30: built on the repository, not as a project-level source (OQ-188): tasks, events and Git links are keyed
  by the repository's integration, so `.project-sync.yaml` names `tasks.source: linear` + `tasks.linear.team` or
  `jira` + `tasks.jira.project` (adapter contract 1.3), and `Fixes ENG-12` links through the task id pattern
  `<KEY>-\d+`. Credentials are the project's: table `task_trackers` (migration `0035_task_trackers`), one row per
  provider, token AES-GCM on the row (OQ-175 pattern), rotated by `make db-rotate-secrets`; REST 1.32
  `GET/PUT/DELETE /api/projects/:projectId/task-trackers[/:provider]`, audited `task_tracker.set/.rotated/.removed`
  without the token. The Jira site is set there, never by a repository file, so a token only goes where a manager
  pointed it. Worker: `adapters/linear/` (GraphQL, cursor pages), `adapters/jira/` (`/rest/api/3/search/jql`,
  `nextPageToken`, ADF → text) over the shared `adapters/tracker-tasks/` mapping; `sync/trackers.ts` reads the
  credentials in the sync transaction with the worker's keyring and the sync job adds it to the reader as
  `listTrackerIssues`; `initial.ts` shares one `applySourceTasks` with GitHub Issues (event ids unchanged for
  issues). An incremental sync with an unchanged head still reads a tracker (`configuration.task_source`).
  Without credentials → `credentials_missing`, a failing tracker → `unreadable`; neither removes tasks.
  Follow-ups: T-127 (settings screen for the credentials), T-128 (Linear and Jira webhooks).
