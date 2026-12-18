# T-018 — Progress rules and risk flags

**Phase:** 2 — Domain · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** M
**Satisfies:** FR-6.7, BR-016, BR-008, AC-13 · **Depends on:** — · **Gated by:** —
**Files:** `packages/domain/src/progress.ts`, `packages/domain/src/risks.ts`

## Goal

Progress figures and delivery-risk flags are pure, configurable rules that return the figure plus an explanation of rule and inputs, and never use commit counts or lines of code.

## Acceptance

- [x] Default rule (OQ-006) and priority-weighted rule implemented; output includes `rule`, `inputs`, `value`
- [x] Risk flags from OQ-014 with per-project thresholds
- [x] No function accepts commit counts or line counts as input (BR-008)
- [x] Tests: `tests/unit/domain/progress.test.ts`, `tests/unit/domain/risks.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: done. `packages/domain/src/progress.ts`: `computeProgress(tasks, { rule, weights? })`, rules
  `task_count` (default) and `priority_weighted` (weights low 1, medium 2, high 3, urgent 5, none 2; OQ-096);
  result `{ rule, formula, inputs, value }`, value null with nothing to count. `packages/domain/src/risks.ts`:
  `detectRisks({ today, now, tasks, milestones, approvals, thresholds })` with flags `task_overdue`,
  `task_blocked`, `milestone_overdue`, `approval_pending`, each `{ rule, inputs }`; `riskThresholds(stored)`
  validates a project's overrides (OQ-097, OQ-098). BR-008 is held by input types (status, priority, dates)
  and a source scan in `progress.test.ts`. Follow-ups: storing the rule and thresholds per project, deriving
  `blockedSince` from task history and calling these from the API is T-117; approvals arrive with T-026 / T-081.
