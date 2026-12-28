# T-123 — Task board follow-ups

**Phase:** 8 — UI · **Release:** R1 · **Status:** ready · **Size:** M
**Satisfies:** FR-5.12, BR-012 · **Depends on:** T-073 · **Gated by:** —
**Files:** `apps/web/src/components/tasks/`, `packages/contracts/src/api/tasks.ts`, `apps/api/src/routes/tasks.ts`

## Goal

The parts of S-08 / S-09 that T-073 left out: the task sheet over the board, an "Agent only" filter, inline edits
on list rows, and an "Updated by <actor>" banner instead of a silent refresh while a field is being edited.

## Acceptance

- [ ] Clicking a row or card opens the task as a side sheet over the board; *Expand* opens the full page
- [ ] `GET /api/projects/:projectId/tasks` takes `agent=true` (an agent change not yet accepted); the board filters by it
- [ ] Assignee and priority change inline on list rows where `editable_fields` allows
- [ ] A `task.changed` for the open task while a field is being edited shows "Updated by <actor>" with reload / keep mine
- [ ] Tests: `tests/e2e/tasks.spec.ts`, `tests/integration/api/tasks.test.ts`

## Notes

- 2026-12-28: created by T-073 (not built there, see its notes).
