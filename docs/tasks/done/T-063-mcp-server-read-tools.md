# T-063 — Mcp server read tools

**Phase:** 4 — Services / API · **Release:** R3 · **Status:** done 2026-12-25 · **Size:** M
**Satisfies:** FR-8.1, AC-14, AC-15, AC-19, NFR-10 · **Depends on:** T-060, T-062 · **Gated by:** —
**Files:** `apps/mcp/src/`, `packages/contracts/src/mcp/`, `docs/fsd/mcp-tools-contract.md`

## Goal

The MCP server exposes the eight read tools over Streamable HTTP with API-token auth, each calling the shared context service, so Claude Code can load project and repository context.

## Acceptance

- [x] Claude Code connects with the documented config and lists all eight tools
- [x] Each tool returns items with provenance; denied scopes return an MCP error, not empty data
- [x] MCP tools contract frozen at 1.0 (T-063)
- [x] Tests: `tests/integration/mcp/read-tools.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: from T-116: also write the user guide `docs/integrations/mcp.md` (connecting an agent to the MCP server: API token, tools, scopes) and link it from `docs/README.md` (NFR-16, OQ-033).
- 2026-12-25: `apps/mcp/src/server.ts` serves the eight read tools over stateless Streamable HTTP with
  `@modelcontextprotocol/sdk` 1.32.3 (pinned; root devDependency for the test client), one server per request
  bound to the resolved token (OQ-143). Tools go through `@pip/api/membership` (`requireProject`, `Caller` =
  user + token) and `@pip/api/context`; refusals are `isError` results (`toToolError`). Context engine gained
  `projectRequirements`, `documentById` / `documentByPath`, `relatedEntities` (db: `listProjectRequirements`,
  `findDocumentsByPath`, `listRelatedEntities`, `findEntityProject`). Contract `packages/contracts/src/mcp/`
  (strict inputs, snapshot `mcp-tools.schema.json`), mcp-tools-contract.md 1.0, user guide
  `docs/integrations/mcp.md` linked from `docs/README.md`. `tokens.test.ts` now expects `initialize` → 200
  instead of 501. `vitest.integration.config.ts` inlines the SDK (its deps ship a `source` export of raw TS).
  **Left open:** box 1 was proven with the SDK's own client over the same transport and headers as the
  documented `.mcp.json`, not with a live Claude Code session: run `claude mcp add` per the guide against
  `make dev-up` and check `/mcp` lists eight tools, then tick it. Dashboard has no token screen yet (T-062 is
  API-only); the guide uses `POST /api/tokens`.
- 2026-12-25: box 1 proven against `make dev-up`: signed up, created a project and a `read` token via
  `POST /api/tokens`, ran the guide's `claude mcp add --transport http --scope project pip
  http://localhost:8088/mcp --header 'Authorization: Bearer ${PIP_MCP_TOKEN}'` (Claude Code 2.1.358), and a
  Claude Code session on that `.mcp.json` listed the eight tools; `get_project_overview` returned the project.
  A project-scope server shows "Pending approval" in `claude mcp list` until approved in an interactive session.
