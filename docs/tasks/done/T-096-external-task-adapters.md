# T-096 — External task adapters

**Phase:** 5 — Integrations · **Release:** R5 · **Status:** done 2026-12-30 · **Size:** L
**Satisfies:** FR-13.1 · **Depends on:** T-051 · **Gated by:** —
**Files:** `apps/worker/src/adapters/github-issues/`, `apps/worker/src/adapters/linear/`

## Goal

GitHub Issues (then Linear, Jira) can be the task source of a repository through adapters with status mapping.

## Acceptance

- [x] GitHub Issues adapter maps labels / state to canonical status with original value kept
- [x] Mixed project: one repo Markdown tasks, one repo GitHub Issues
- [x] Tests: `tests/integration/adapters/github-issues.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-30: done (OQ-174). Adapter `apps/worker/src/adapters/github-issues/` (`issuesToTasks`); the GitHub reader
  lists issues (`listIssues`, new optional method of the reader port); `syncIssueTasks` in `sync/initial.ts`; an
  incremental sync with an unchanged head still reads an issues source (`sync/incremental.ts`); the GitHub `issues`
  webhook queues that sync (github-integration.md 1.2); adapter contract 1.2. Linear and Jira are not built: the
  acceptance asks for GitHub Issues only, and `apps/worker/src/adapters/linear/` on **Files:** is left for a later
  task (OQ-174).
- 2026-12-30: follow-up T-124 (Linear, Jira).
