# T-076 — Developer view

**Phase:** 8 — UI · **Release:** R3 · **Status:** done 2026-12-28 · **Size:** M
**Satisfies:** FR-6.1 · **Depends on:** T-073, T-060 · **Gated by:** —
**Files:** `apps/web/src/app/(project)/developer/`

## Goal

A developer home shows assigned tasks, technical context and architecture docs, active branches and PRs, related requirements, decisions, and how to connect an agent (MCP config and token).

## Acceptance

- [x] Every FR-6.1 item present with data from the dev seed
- [x] "Connect Claude Code" panel creates a token and shows the MCP config once
- [x] Tests: `tests/e2e/developer-view.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-17: design (T-069): no R1 wireframe; the shell keeps a "Views → Developer" slot ([S-01 shell](../../design/wireframes/01-shell.html)); design it when the task becomes active.
- 2026-12-28: done. `…/developer`, linked in the project nav. Sections read the REST context routes (T-066), so
  they show what MCP returns: my open tasks (assignee `me`) with pull requests and delivery stage from
  `GET /api/tasks/:taskId/links`, technical context (overview + repositories), architecture / agent instruction /
  development note documents, recent activity, requirements, decisions. "Connect Claude Code" creates a token
  (`read`, optionally `write`) and shows `export PIP_MCP_TOKEN=…`, the `claude mcp add` command and `.mcp.json`
  until *Done* or a reload; `docs/integrations/mcp.md` 1.2 points at it. The UAT seed had no decision and no pull
  request: `tools/seed/uat.ts` now adds DEC-1 (platform) and PR #900 linked to Dana's runbook task. Verified on the
  seeded dev stack by applying the same two inserts (the seed itself needs a fresh stack and was not re-run).
