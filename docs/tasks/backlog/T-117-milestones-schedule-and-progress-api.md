# T-117 — Milestones schedule and progress api

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** blocked (by T-018, T-032) · **Size:** M
**Satisfies:** FR-5.13, FR-6.2, FR-6.7, AC-13 · **Depends on:** T-018, T-032 · **Gated by:** —
**Files:** `apps/api/src/routes/milestones.ts`, `apps/api/src/routes/schedule.ts`, `apps/api/src/routes/progress.ts`

## Goal

The PM overview and the Gantt view have their data: milestones can be listed and managed, the project schedule is served with derived bar dates and dependency edges, and project progress is served with the rule and inputs that produced it.

## Acceptance

- [ ] `GET/POST/PATCH /api/projects/:projectId/milestones` with task counts (done, total) and a late flag (REST need R-19 in `docs/design/screens.md`)
- [ ] `GET /api/projects/:projectId/schedule` returns tasks with start, due and how the start was derived (OQ-035) plus dependency edges, filtered by milestone, assignee, repository and status, in pages of 100 (R-20)
- [ ] `GET /api/projects/:projectId/progress` returns rule, value, inputs, tiles, milestone summary, blocked tasks (≤ 20) and a 12-week done trend; `?explain=1` adds the counted task ids (R-21, OQ-006)
- [ ] Changing the project's progress rule changes the figure and its inputs
- [ ] Only data the caller may read is returned
- [ ] Tests: `tests/integration/api/milestones.test.ts`, `tests/integration/api/schedule.test.ts`, `tests/integration/api/progress.test.ts`

## Notes

- 2026-12-17: created at the close of T-069; the design's REST needs R-19, R-20 and R-21 had no owner task. T-077 and T-078 depend on it.
- 2026-12-18: T-032 serves `progress: null` on the project body (R-05 / R-06) and does not accept
  `settings.progress_rule` (OQ-074). Fill `progress` from the T-018 rule and add the setting here.
