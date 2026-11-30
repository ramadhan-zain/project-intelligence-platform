# T-022 — Schema tasks milestones history

**Phase:** 3 — Persistence · **Release:** R1 · **Status:** done 2026-11-30 · **Size:** M
**Satisfies:** FR-2.2, FR-2.11, FR-2.14, FR-5.5 · **Depends on:** T-021 · **Gated by:** —
**Files:** `packages/db/src/schema/tasks.ts`

## Goal

Tasks (with type, labels, original status, source reference), task versions, comments, dependencies and milestones are stored, and every task update writes a version row in the same transaction.

## Acceptance

- [x] Columns cover FR-2.2 plus `original_status`, `type`, `labels`, `milestone_id`, `source_*`, nullable `start_date` (OQ-035)
- [x] Update helper writes `task_versions` atomically
- [x] Unique `(project_id, source, external_id)` prevents duplicates
- [x] Tests: `tests/integration/db/tasks.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-11-20: `start_date` added for the Gantt view (D-006, OQ-035).
- 2026-11-29: OQ-043 added as assumed (source key, milestone statuses, dependency scope, version content). Allowed values for priority and type follow adapter-contract.md; T-011 should move `TASK_PRIORITIES` / `TASK_TYPES` from `packages/db/src/schema/tasks.ts` to contracts.
- 2026-11-29: history is written by `createTask` / `updateTask` (`packages/db/src/tasks.ts`); T-034 and T-051 must use them, since a direct `tx.update(tasks)` writes no version row. Shared column helpers moved from `tenancy.ts` to `schema/shared.ts`; `repository_integrations` got a unique (id, project_id, organization_id) as foreign key target.
- 2026-11-29: `0002_tasks.sql` is hand-edited: drizzle-kit emitted that unique key after the foreign key that needs it. Not stored yet: external assignee id and parent task id of the canonical task (T-051 decides).
- 2026-11-30: closed. `make lint` clean, unit 15 passed, integration 85 passed, trace 189/189. Follow-ups noted on T-011, T-034 and T-051. Nothing fully unblocked: T-034 waits for T-016, T-051 for T-050 and T-016, T-060 for T-023 and T-025.
