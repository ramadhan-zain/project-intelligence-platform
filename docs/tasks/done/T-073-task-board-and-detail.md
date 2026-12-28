# T-073 — Task board and detail

**Phase:** 8 — UI · **Release:** R1 · **Status:** done 2026-12-28 · **Size:** L
**Satisfies:** FR-5.2, FR-5.12, FR-4.7, AC-9, AC-10, AC-20 · **Depends on:** T-070, T-034, T-043 · **Gated by:** —
**Files:** `apps/web/src/app/[orgSlug]/p/[projectId]/board/`, `…/tasks/[taskId]/`, `apps/web/src/components/tasks/`

## Goal

A cross-repository task board (list view and Kanban view, D-006) and task detail show canonical and original status, source, links to PRs / commits, history, comments, dependencies and blocked state, and allow manual linking — usable without Git access.

## Acceptance

- [x] Board filters by repository, status, assignee, label; blocked tasks highlighted and filterable
- [x] Source-owned fields read-only with the reason shown
- [x] List / Kanban toggle; Kanban has one column per canonical status and keeps the board filters
- [x] Dragging a platform-owned task to another column updates its status (SSE refreshes other viewers); a source-owned card cannot be dragged and shows why
- [x] A PM account with no GitHub access can use every screen
- [x] Tests: `tests/e2e/tasks.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-11-20: Kanban view added (D-006, FR-5.12).
- 2026-12-17: design (T-069): [S-08 list](../../design/wireframes/08-board-list.html), [Kanban](../../design/wireframes/08-board-kanban.html), [board states](../../design/wireframes/08-board-states.html), [S-09 task detail](../../design/wireframes/09-task-detail.html), [detail states](../../design/wireframes/09-task-detail-states.html); markers in [screens.md](../../design/screens.md) §2; REST needs R-10–R-18; OQ-047, OQ-048, OQ-050.
- 2026-12-22: from T-121: show open sync conflicts of a task to managers (`GET /api/projects/:projectId/conflicts`, filter by `entity.id`) with a resolve action (`POST …/resolve`).
- 2026-12-26: from T-065: show the task's implementation summaries on task detail
  (`GET /api/tasks/:taskId/implementation-summaries`), with an "Agent" badge when `agent_generated`; this closes
  T-065's "visible on task detail" box.
- 2026-12-28: routes as screens.md §1: `/:orgSlug/p/:projectId/board?view=list|kanban` and `…/tasks/:taskId`
  (full page; the side sheet over the board is not built). Kanban loads each status column on its own (50, Load
  more, total in the header; OQ-047) with the board's filters. A card moves by drag or by its move handle (Space,
  ← / →, Space; Escape cancels); a card whose status the caller may not change is dashed with 🔒, and a drag or
  pick-up shows the reason. Detail: fields editable in place where `editable_fields` allows, 🔒 + `lock_reason`
  otherwise, `If-Match` with a Reload offer on `409`; dependencies, Git links with manual link / unlink (empty
  state when the project has no repository, OQ-048), implementation summaries (T-065), open sync conflicts for
  `project.manage` with *Mark resolved* (T-121), comments with *Accept* for agent ones, history.
- 2026-12-28: assignee choices are the project members plus the signed-in user, who may read the project through
  the organization role without a project membership (OQ-093).
- 2026-12-28: not built: the "Agent only" filter (`ListTasksQuery` has no `created_via`), an inline edit on list
  rows, and the "Updated by <actor>" banner while editing (S-09 SSE note): a field saves on change, and a stale save
  answers `409` with Reload.
