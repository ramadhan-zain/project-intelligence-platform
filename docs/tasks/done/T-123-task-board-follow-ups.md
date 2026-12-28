# T-123 — Task board follow-ups

**Phase:** 8 — UI · **Release:** R1 · **Status:** done 2026-12-28 · **Size:** M
**Satisfies:** FR-5.12, BR-012 · **Depends on:** T-073 · **Gated by:** —
**Files:** `apps/web/src/components/tasks/`, `packages/contracts/src/api/tasks.ts`, `apps/api/src/routes/tasks.ts`

## Goal

The parts of S-08 / S-09 that T-073 left out: the task sheet over the board, an "Agent only" filter, inline edits
on list rows, and an "Updated by <actor>" banner instead of a silent refresh while a field is being edited.

## Acceptance

- [x] Clicking a row or card opens the task as a side sheet over the board; *Expand* opens the full page
- [x] `GET /api/projects/:projectId/tasks` takes `agent=true` (an agent change not yet accepted); the board filters by it
- [x] Assignee and priority change inline on list rows where `editable_fields` allows
- [x] A `task.changed` for the open task while a field is being edited shows "Updated by <actor>" with reload / keep mine
- [x] Tests: `tests/e2e/tasks.spec.ts`, `tests/integration/api/tasks.test.ts`

## Notes

- 2026-12-28: created by T-073 (not built there, see its notes).
- 2026-12-28: done. The sheet is `?task=<id>` on the board (and the Gantt, the developer view): Back closes it,
  *Expand* opens `…/tasks/:taskId`; a row or card opens it except on its own link, handle or inline control.
  `agent=true` on `GET …/tasks` and `…/tasks/counts` = `agent_changed_at` set and `accepted_at` null (REST contract
  1.22); the board checkbox is "Agent only". List rows edit assignee and priority inline where `editable_fields`
  allows, with `If-Match` from the row or the caller's own last save. The "Updated by <actor>" banner covers the
  in-place editors that hold typed text (title, description, labels); selects save on change. The actor is the
  task's latest history entry. Existing e2e `getByLabel("Assignee")` on the board now uses `exact: true` (inline
  selects are labelled "Assignee of <title>").
