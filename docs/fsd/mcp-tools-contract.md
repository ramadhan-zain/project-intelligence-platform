# MCP tools contract

**Version:** 1.0 (2026-12-25) — read tools frozen by T-063; a change is a new minor (additive) or major version.
**Changelog:** 1.0 the eight read tools, their inputs, results and errors, transport and auth (T-063, OQ-143) ·
0.1 tool list from source §10.1 (FR-8.1, FR-8.2).
**Schema source:** `packages/contracts/src/mcp/`; snapshot `packages/contracts/snapshots/mcp-tools.schema.json`.
**User guide:** [`../integrations/mcp.md`](../integrations/mcp.md).

Transport: Streamable HTTP at `/mcp` (OQ-020), stateless: every request is a JSON-RPC message with its own
`Authorization: Bearer <API token>` (T-062), resolved on every request and never cached (NFR-17), so a revoked
token is refused on its next call. No session id. A missing, unknown, revoked or expired token is HTTP `401`
`{ error: "unauthorized" }` with `WWW-Authenticate: Bearer`. A token sees its own organization only, with its
user's project roles (OQ-137); `read` and `write` tokens both use the read tools.

## Read tools (1.0)

Each tool calls the context engine (T-060, OQ-140), the same functions REST serves (T-066). Inputs are strict
objects: an unknown argument is refused. Lists are bounded and say `{ items, total, truncated }`. Every item
carries `provenance: { authority: authoritative | generated | agent_generated, source: { type, name?, repository?,
path?, url?, commit? } }`. The result is the JSON object as `structuredContent` and as its text content.

| Tool | Input | Output |
|---|---|---|
| `get_project_overview` | `project_id` | project, milestones, task counts by canonical status, repositories, key documents (references), active tasks, known issues, recent activity; `omitted` sections |
| `get_repository_context` | `repository_id`, `include_content?` | repository, its documents, conventions (agent instructions, with content when asked), active tasks, recent activity, decisions; `omitted` |
| `get_project_tasks` | `project_id`, `status?` (one or up to 10), `assignee?` (user id), `repository_id?`, `query?`, `limit?` (≤ 100, default 25) | canonical tasks, most recently changed first |
| `get_recent_activity` | `project_id`, `limit?` (≤ 50, default 20), `since?`, `repository_id?` | events, newest first |
| `get_project_requirements` | `project_id`, `status?`, `task_id?`, `limit?` (≤ 50) | requirements with their latest approved version; with `task_id` only those related to the task, with `related_by` |
| `get_technical_decisions` | `project_id`, `query?`, `repository_id?`, `include_superseded?`, `limit?` (≤ 50) | decisions whose text matches every word (no vectors — BR-018) |
| `get_document` | `document_id`, or `project_id` + `path` (+ `repository_id` when several repositories hold the path) | document reference with `content` (≤ 24 000 characters, `content_truncated`), version, provenance |
| `get_related_entities` | `entity_type` (`task` · `requirement` · `pull_request` · `commit`), `entity_id` | the entity's label, and its tasks, requirements, pull requests, commits, QA results, decisions and documents, ≤ 20 each, with `linked_by`; `omitted` |

Annotations: `readOnlyHint: true`, `openWorldHint: false`.

**Errors.** A tool refusal is a tool result with `isError: true` whose text is `{ "error", "message" }`, never
an empty list: `not_found` (the entity, or its project, does not exist or the caller may not read it — the two are
not told apart, OQ-070), `forbidden` (the project is readable but this section is not), `ambiguous` (a path held by
several repositories), `internal`. Arguments that fail the input schema are a tool error from the SDK naming the
field.

## Write tools (T-064)

| Tool | Kind | Input | Output |
|---|---|---|---|
| `update_task_status` | write | `task_id`, `status`, `note?` | updated task; refused when the task's source owns status (FR-8.3) |
| `add_project_note` | write | `project_id`, `text`, `task_id?` | note (agent-generated) |
| `publish_progress` | write | `project_id`, `task_id?`, `summary`, `status?` | progress event (agent-generated) |
| `create_change_request` | write | `requirement_id`, `description`, `reason`, `impact[]` | CR in `pending` (R4) |
| `submit_implementation_summary` | write | `task_id`, `summary`, `changed_files[]`, `pull_request?` | summary (agent-generated) |

Writes need a `write` token, are audited (FR-10.5) and marked agent-generated (BR-012).
