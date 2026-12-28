# T-077 — Pm view progress

**Phase:** 8 — UI · **Release:** R1 · **Status:** done 2026-12-28 · **Size:** M
**Satisfies:** FR-6.2, FR-6.7, AC-13 · **Depends on:** T-073, T-018, T-117 · **Gated by:** —
**Files:** `apps/web/src/app/(project)/overview/`

## Goal

A PM overview shows progress with the rule and inputs that produced it, task distribution, milestones and blocked tasks (approvals, requirement changes and risks join in T-088).

## Acceptance

- [x] Progress figure has an "explain" panel listing rule and counted tasks
- [x] Changing the project's progress rule changes the figure and the explanation
- [x] Tests: `tests/e2e/pm-view.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-11-20: UI reference from the product owner: a one-off task-progress dashboard of another project
  (static snapshot of its `docs/tasks/` folders). Worth keeping here:
  - headline tiles: % done, done of total, active, backlog split into ready / blocked / waiting;
  - progress per group as stacked bars (done / active / remaining) with "n of m · %" labels and tooltips;
  - a sentence summary above the tiles ("x % done; A leads, B trails; n ready to start");
  - a "How this is counted" panel, which is what the explain panel must be (FR-6.7).
  It also showed progress weighted by task size (S/M/L). Tasks have no size field and OQ-006 offers
  count or priority weighting only, so a size-weighted rule needs an OQ answer first; not in scope here.
  Missing from that reference and required here: milestones, blocked tasks, trend over time (from task
  history), live updates. Kanban and Gantt views: T-073, T-078 (D-006).
- 2026-12-17: design (T-069): [S-12 PM overview](../../design/wireframes/12-pm-overview.html); [screens.md](../../design/screens.md) S-12; REST need R-21 is built by T-117.
- 2026-12-28: done. S-12 at `…/overview` replaces the T-070 project page (its "Latest tasks" stays at the bottom):
  summary sentence, tiles (done %, in progress / review, ready, waiting, blocked), "How this is counted" with rule,
  formula, inputs, weights, result and scope and the counted tasks on demand (`?explain=1` ids, titles from the
  task list, first 100), milestones with done / total and late flag, distribution by status / assignee / repository
  (R-11; each row opens the board filtered), blocked tasks (≤ 20, "See all on the board") and the 12-week done
  trend with a screen-reader table. `?milestone=<id>` scopes the page. Refetch follows the project stream at once;
  the 2 s debounce of S-12 is not built. Distribution bars use one hue (magnitude), so no categorical palette.
