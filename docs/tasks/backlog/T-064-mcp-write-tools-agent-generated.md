# T-064 — Mcp write tools agent generated

**Phase:** 4 — Services / API · **Release:** R3 · **Status:** blocked (by T-063, T-034) · **Size:** M
**Satisfies:** FR-8.2, FR-8.3, FR-8.5, BR-012, AC-16, AC-17 · **Depends on:** T-063, T-034 · **Gated by:** —
**Files:** `apps/mcp/src/tools/write/`

## Goal

The write tools update task status, add notes, publish progress, create change requests (stub until T-081) and submit implementation summaries, each checking authorization and source ownership and marking output agent-generated.

## Acceptance

- [ ] `update_task_status` on a source-owned task refused with reason
- [ ] Every write stored with `origin = agent` and shown as agent-generated until accepted
- [ ] Writes audited
- [ ] Tests: `tests/integration/mcp/write-tools.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: from T-039: agent writes use `recordAudit` (`packages/db/src/audit.ts`) with `actorType: "agent"`; add each new
  action to `AUDIT_ACTIONS` (OQ-080).
- 2026-12-17: tasks and task comments have no agent marker yet (documents and decisions have `origin = agent`);
  OQ-050 proposes `created_via` + `accepted_by` / `accepted_at` on both, and an accept action (REST need R-17,
  `docs/design/screens.md`). The schema change belongs here.
