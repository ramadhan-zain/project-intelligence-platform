# T-124 — Linear and Jira task adapters

**Phase:** 5 — Integrations · **Release:** R5 · **Status:** ready · **Size:** L
**Satisfies:** FR-13.1 · **Depends on:** T-096 · **Gated by:** —
**Files:** `apps/worker/src/adapters/linear/`, `apps/worker/src/adapters/jira/`, `apps/worker/src/sync/initial.ts`

## Goal

Linear and Jira can be the task source of a project, as GitHub Issues is (T-096), with the same status mapping.

## Acceptance

- [ ] Linear issues sync as tasks with status mapping and `task.deleted` for gone ones
- [ ] Jira issues sync as tasks with status mapping and `task.deleted` for gone ones
- [ ] Credentials stored encrypted (OQ-175 pattern), never answered
- [ ] Tests: `tests/integration/adapters/linear.test.ts`, `tests/integration/adapters/jira.test.ts`

## Notes

- 2026-12-30: created by T-096 close. T-096 built GitHub Issues only (OQ-174); Linear and Jira have no repository
  to hang off, so they likely need a project-level source like `documentation_sources` (OQ-175).
