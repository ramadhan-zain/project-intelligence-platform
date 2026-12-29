# T-084 — Qa interface and results

**Phase:** 8 — UI · **Release:** R4 · **Status:** done 2026-12-29 · **Size:** L
**Satisfies:** FR-6.4, FR-2.8, AC-22 · **Depends on:** T-080, T-026 · **Gated by:** —
**Files:** `apps/web/src/app/[orgSlug]/p/[projectId]/qa/`, `apps/web/src/components/qa/`, `apps/api/src/routes/qa-results.ts`, `packages/db/src/qa-results.ts`, `packages/contracts/src/api/qa-results.ts`, `packages/db/migrations/0029_qa_result_bugs.sql`

## Goal

QA sees tasks ready for testing with acceptance criteria and PR references, records results, files bugs (OQ-013) and tracks regressions.

## Acceptance

- [x] QA result recorded against task and requirement, visible in traceability
- [x] Bug created as task `type = bug` linked to the failing result
- [x] Tests: `tests/e2e/qa.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-29: built the QA view (`/qa`: ready for testing, regressions, test results), QA results recorded
  against a task and/or requirement (tester and time; a completed result is final, a retest is a new result),
  bugs filed once from a failed result as tasks `type = bug` (`qa_results.bug_task_id`, migration 0029) and linked
  to the result's requirements, and QA results on the task, requirement and bug detail. REST contract 1.25 (six
  routes; errors `already_completed`, `not_failed`, `bug_filed`); `qa.completed` is now sent. Positions taken as
  OQ-162 – OQ-165 (assumed): ready for testing = in review or merged PR until the latest result passes; the queue
  shows the acceptance criteria of the latest approved requirement version; QA writes are not audited (OQ-030);
  regressions = a failure after an earlier pass. Tests: `tests/integration/api/qa-results.test.ts` (8),
  isolation suite entries, `tests/e2e/qa.spec.ts`. Follow-ups: the UAT data set has no in-review task linked to
  `REQ-1`, so the AC-22 steps create one (seed change belongs to T-106 if wanted); the requirement → task → PR → QA
  chain view is T-085, now unblocked.
