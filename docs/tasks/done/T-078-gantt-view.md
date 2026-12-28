# T-078 — Gantt view

**Phase:** 8 — UI · **Release:** R1 · **Status:** done 2026-12-28 · **Size:** M
**Satisfies:** FR-5.13 · **Depends on:** T-073, T-034, T-117 · **Gated by:** —
**Files:** `apps/web/src/app/(project)/gantt/`

## Goal

A Gantt view shows the project schedule: tasks as bars from start to due date, grouped by milestone,
with milestone markers and dependency links (D-006). Bar dates follow OQ-035.

## Acceptance

- [x] Bars grouped by milestone; milestone target dates drawn as markers; a "today" line
- [x] Dependency links drawn between tasks (`task_dependencies`); blocked and overdue tasks highlighted
- [x] Task without a start date uses the derived start (first move to `in_progress`); due date only → marker; neither → "Unscheduled" lane
- [x] Same filters as the task board; day / week / month zoom; clicking a bar opens task detail
- [x] Dragging a bar changes `start_date` / `due_date` only on platform-native tasks; source-owned bars are locked with the reason shown
- [x] Live updates via SSE
- [x] Tests: `tests/e2e/gantt.spec.ts`

## Notes

- 2026-11-20: created after D-006 (product owner asked for Kanban and Gantt views).
- 2026-12-17: design (T-069): [S-13 Gantt](../../design/wireframes/13-gantt.html); [screens.md](../../design/screens.md) S-13; REST needs R-19, R-20 are built by T-117.
- 2026-12-28: done. `…/gantt` (S-13). Acceptance and S-13 disagreed (S-13: read-only chart, week / month / quarter);
  built to the Acceptance (drag on platform-native tasks, day / week / month) and S-13 updated. The schedule (R-20)
  now takes the board's other filters and returns `is_blocked` and `version` (REST contract 1.22), so the Gantt
  uses the board's filter bar and query string. Dragging shifts `start_date` and `due_date` by whole days
  (`If-Match`); a bar with only a derived start gets `start_date`. A synchronized bar is locked even though OQ-094
  leaves its dates editable in task detail: the Acceptance asks for platform-native only. Drag is pointer only;
  the keyboard path is task detail (sheet). Draws at most 1000 tasks, then asks for a milestone filter.
