# T-065 — Implementation summary publishing

**Phase:** 4 — Services / API · **Release:** R3 · **Status:** done 2026-12-28 · **Size:** S
**Satisfies:** FR-8.7 · **Depends on:** T-064, T-037 · **Gated by:** —
**Files:** `apps/api/src/services/implementation-summaries.ts`

## Goal

Implementation summaries arrive via MCP, REST and the `implementation.summary` event and are linked to the task, its PR and commits.

## Acceptance

- [x] Same summary through any of the three paths yields one linked record
- [x] Visible on task detail as agent-generated
- [x] Tests: `tests/integration/api/implementation-summaries.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-25: from T-064: MCP `submit_implementation_summary` stores an `implementation.summary` event (source
  `agent` / `mcp`, no integration, payload with `task_external_id` and `task_id`) and leaves it unprocessed; the
  worker skips it as `unsupported_event_type` until this task adds its processor, so replay those skipped ones
  here (OQ-146).
- 2026-12-26: one `implementation_summaries` row per task and identity (text, sorted commit shas, PR number;
  OQ-149), migration `0026`. Written by `publishImplementationSummary` (`apps/api/src/services/`) for REST
  (`GET/POST /api/tasks/:taskId/implementation-summaries`, REST 1.21) and MCP (now writes it directly, sync result
  `applied`, takes `commits[]?`, answers `implementation_summary { id, created }`; MCP contract 1.2), and by the
  `implementation.summary` processor (`apps/worker/src/processors/implementation-summary.ts`) for intake events.
  PR and commits are resolved when read. Migration 0026 clears the `skipped` / `unsupported_event_type` results of
  earlier summary events so sync recovery replays them (its 7-day look-back bounds that).
- 2026-12-26: "visible on task detail as agent-generated": the REST list answers `agent_generated`; the task detail
  screen that shows it is T-073's, so that box closes with T-073.
- 2026-12-28: closed by T-073: task detail shows the summaries with the `Agent` badge (`tests/e2e/tasks.spec.ts`).
