# Connecting an agent over MCP

**Version:** 1.0 (2026-12-25, T-063) · FR-8.1, OQ-020, OQ-137, OQ-143 · contract
[`../fsd/mcp-tools-contract.md`](../fsd/mcp-tools-contract.md)

The platform's MCP server gives an agent such as Claude Code read access to the projects its user can read:
tasks, requirements, documents, technical decisions and git activity, each item with where it came from. It
reads records only: no AI summarises anything on the way (NFR-5).

## 1. Create an API token

The dashboard has no token screen yet: create the token through the REST API, signed in. Copy the value of the
`pip_session` cookie from your browser after signing in, and the organization id from the dashboard URL, then:

```sh
curl -s https://pip.example.org/api/tokens \
  -H 'content-type: application/json' -H "cookie: pip_session=$PIP_SESSION" \
  -d '{ "organization_id": "<organization id>", "name": "Claude Code on my laptop", "scopes": ["read"] }'
```

The answer's `token` (`pip_pat_…`) is shown once: copy it now. `read` is enough for every tool today; add
`"expires_at"` for an expiry. A token reaches one organization, and within it exactly what you can see.
`GET /api/tokens?organization_id=<id>` lists yours, `DELETE /api/tokens/<id>` revokes one, and the next request with it fails.

## 2. Add the server to Claude Code

Keep the token out of committed files. Export it in the shell that starts Claude Code:

```sh
export PIP_MCP_TOKEN=pip_pat_…
```

Then add the server, for yourself (`--scope user`) or for the repository (`--scope project`, which writes
`.mcp.json` with the variable, not the token):

```sh
claude mcp add --transport http --scope project pip https://pip.example.org/mcp \
  --header 'Authorization: Bearer ${PIP_MCP_TOKEN}'
```

which is this `.mcp.json`:

```json
{
  "mcpServers": {
    "pip": {
      "type": "http",
      "url": "https://pip.example.org/mcp",
      "headers": { "Authorization": "Bearer ${PIP_MCP_TOKEN}" }
    }
  }
}
```

Replace `https://pip.example.org` with your platform's address (`PUBLIC_URL`; locally `http://localhost:8088/mcp`
with `make dev-up`). `claude mcp list` should show `pip` connected, and `/mcp` in a session lists eight tools.

## 3. The tools

| Tool | Ask it for |
|---|---|
| `get_project_overview` | the project at a glance: start here, with the project id from the dashboard URL |
| `get_repository_context` | what to read before working in a repository: its instructions, architecture, conventions |
| `get_project_tasks` | tasks by status, assignee or repository |
| `get_recent_activity` | the latest changes, pushes and pull requests |
| `get_project_requirements` | requirements with their approved version, or those of one task |
| `get_technical_decisions` | decisions matching some words, e.g. "queue retry" |
| `get_document` | one document's content, by id or by its path in a repository |
| `get_related_entities` | what a task, requirement, pull request or commit is linked to |

Every item says whether it is authoritative (from its source or the platform), generated, or agent-generated, and
where it came from (repository, path, commit, URL). Something you may not read answers an error (`not_found`),
never an empty list, so the agent knows to ask rather than assume there is nothing.

## Troubleshooting

| Symptom | Cause |
|---|---|
| `claude mcp list` shows `pip` "Pending approval" | a `--scope project` server: start `claude` in the repository once and approve it |
| `401 unauthorized` | token missing, mistyped, revoked or expired; or `PIP_MCP_TOKEN` not set where Claude Code started |
| `not_found` for a project you can see | the token belongs to another organization: a token reaches one |
| `ambiguous` from `get_document` | two repositories hold that path: pass `repository_id` |
