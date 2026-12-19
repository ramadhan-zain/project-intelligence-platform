# T-117 — Milestones schedule and progress api

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** done 2026-12-19 · **Size:** M
**Satisfies:** FR-5.13, FR-6.2, FR-6.7, AC-13 · **Depends on:** T-018, T-032 · **Gated by:** —
**Files:** `apps/api/src/routes/milestones.ts`, `apps/api/src/routes/schedule.ts`, `apps/api/src/routes/progress.ts`

## Goal

The PM overview and the Gantt view have their data: milestones can be listed and managed, the project schedule is served with derived bar dates and dependency edges, and project progress is served with the rule and inputs that produced it.

## Acceptance

- [x] `GET/POST/PATCH /api/projects/:projectId/milestones` with task counts (done, total) and a late flag (REST need R-19 in `docs/design/screens.md`)
- [x] `GET /api/projects/:projectId/schedule` returns tasks with start, due and how the start was derived (OQ-035) plus dependency edges, filtered by milestone, assignee, repository and status, in pages of 100 (R-20)
- [x] `GET /api/projects/:projectId/progress` returns rule, value, inputs, tiles, milestone summary, blocked tasks (≤ 20) and a 12-week done trend; `?explain=1` adds the counted task ids (R-21, OQ-006)
- [x] Changing the project's progress rule changes the figure and its inputs
- [x] Only data the caller may read is returned
- [x] Tests: `tests/integration/api/milestones.test.ts`, `tests/integration/api/schedule.test.ts`, `tests/integration/api/progress.test.ts`

## Notes

- 2026-12-17: created at the close of T-069; the design's REST needs R-19, R-20 and R-21 had no owner task. T-077 and T-078 depend on it.
- 2026-12-18: T-032 serves `progress: null` on the project body (R-05 / R-06) and does not accept
  `settings.progress_rule` (OQ-074). Fill `progress` from the T-018 rule and add the setting here.
- 2026-12-19: done (REST contract 1.12, migration `0013_planning`: `projects.settings`, `milestones.version`).
  Milestones: list by position (≤ 100, `status` filter), create / `PATCH` (`If-Match`) with `project.manage`;
  `task_counts` = done of all but cancelled, `is_late` = target before today (UTC) and not completed / cancelled
  (OQ-107). Schedule: pure `scheduleBar` in `@pip/domain` (OQ-035); first move to `in_progress` read from
  `task_versions`; ordered by milestone position (none last), start, due, title; default hides `cancelled`; edges
  with either end in the page. Progress: `computeProgress` (T-018) under `projects.settings.progress_rule`,
  changed through the project's `PATCH` (`settings.progress_rule`, `null` = default; OQ-108); tiles from pure
  `progressTiles` (OQ-107); blocked = `blocked` status or an open blocker, oldest change first, ≤ 20 plus
  `blocked_total`; trend = versions that set `status` to `done` per ISO week, 12 weeks (OQ-108); `?explain=1`
  adds counted ids; `?milestone_id` narrows everything. The project body's `progress` is now filled (OQ-074).
  The S-12 summary sentence and the status / assignee / repository distribution come from R-11 counts in the UI
  (T-077). Fixed in passing: subqueries now name `"tasks"."id"` etc. explicitly, since Drizzle renders a bare
  `"id"` in single-table selects.
