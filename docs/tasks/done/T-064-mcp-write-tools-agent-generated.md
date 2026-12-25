# T-064 — Mcp write tools agent generated

**Phase:** 4 — Services / API · **Release:** R3 · **Status:** done 2026-12-25 · **Size:** M
**Satisfies:** FR-8.2, FR-8.3, FR-8.5, BR-012, AC-16, AC-17 · **Depends on:** T-063, T-034 · **Gated by:** —
**Files:** `apps/mcp/src/tools/write/`

## Goal

The write tools update task status, add notes, publish progress, create change requests (stub until T-081) and submit implementation summaries, each checking authorization and source ownership and marking output agent-generated.

## Acceptance

- [x] `update_task_status` on a source-owned task refused with reason
- [x] Every write stored with `origin = agent` and shown as agent-generated until accepted
- [x] Writes audited
- [x] Tests: `tests/integration/mcp/write-tools.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: from T-039: agent writes use `recordAudit` (`packages/db/src/audit.ts`) with `actorType: "agent"`; add each new
  action to `AUDIT_ACTIONS` (OQ-080).
- 2026-12-17: tasks and task comments have no agent marker yet (documents and decisions have `origin = agent`);
  OQ-050 proposes `created_via` + `accepted_by` / `accepted_at` on both, and an accept action (REST need R-17,
  `docs/design/screens.md`). The schema change belongs here.
- 2026-12-25: `apps/mcp/src/tools/write/` serves the five FR-8.2 tools (MCP tools contract 1.1): `write` scope and
  the user's project permission, `assertNotSourceOwned` as REST (`source_owned` tool error), one transaction,
  `recordAudit` with actor type `agent`. Marks (migration 0024, OQ-050 refined by OQ-146): `tasks.agent_changed_at`
  + `accepted_by/at`, `task_versions.via`, `task_comments.created_via` + accept fields, `documents.accepted_by/at`;
  REST `agent { … }` on task, comment and document bodies, history actor `agent`, read-tool provenance
  `agent_generated`; REST task and comment writes with an API token are marked too. Accept routes R-17 (REST 1.19),
  person only. Project note = `development_notes` agent document; progress = `progress.published` event (agent,
  no integration, recorded `applied`); summary = `implementation.summary` event left for T-065; change requests
  `unavailable` until T-081. Tests: `tests/integration/mcp/write-tools.test.ts` (12), agent actions in
  `audit.test.ts`, contract unit tests. Follow-ups: T-065 processes (and replays) summaries; a document created over
  REST with an API token is still `origin = platform` (only tasks and comments are marked on REST).
