# MCP tools contract

**Version:** 1.4 (2026-12-30) — read tools frozen by T-063, write tools added by T-064; a change is a new minor
(additive) or major version.
**Changelog:** 1.4 `create_change_request` stores a real change request, a draft, and takes `title?` and
`proposed?` (T-081, OQ-176) · 1.3 `related_by` and `linked_by` may be `link`, the explicit requirement ↔ task link (T-080,
OQ-152) · 1.2 `submit_implementation_summary` takes `commits[]?` and answers the stored summary
(`implementation_summary { id, created }`) (T-065, OQ-149) · 1.1 the five write tools, their inputs, results and errors `source_owned`, `unavailable` (T-064,
OQ-146) · 1.0 the eight read tools, their inputs, results and errors, transport and auth (T-063, OQ-143) ·
0.1 tool list from source §10.1 (FR-8.1, FR-8.2).
**Schema source:** `packages/contracts/src/mcp/`; snapshots `packages/contracts/snapshots/mcp-tools.schema.json`
(read) and `mcp-write-tools.schema.json` (write).
**User guide:** [`../integrations/mcp.md`](../integrations/mcp.md).

Transport: Streamable HTTP at `/mcp` (OQ-020), stateless: every request is a JSON-RPC message with its own
`Authorization: Bearer <API token>` (T-062), resolved on every request and never cached (NFR-17), so a revoked
token is refused on its next call. No session id. A missing, unknown, revoked or expired token is HTTP `401`
`{ error: "unauthorized" }` with `WWW-Authenticate: Bearer`. A token sees its own organization only, with its
user's project roles (OQ-137); `read` and `write` tokens both use the read tools. Read-tool answers are cached
(T-061, OQ-147): a change to a record an answer read invalidates it at once; only user names and date-relative
fields may lag, by at most 5 minutes. The token and the caller's grants are checked on every call, cached or not.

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
| `get_project_requirements` | `project_id`, `status?`, `task_id?`, `limit?` (≤ 50) | requirements with their latest approved version; with `task_id` only those related to the task, with `related_by` (`link`, `qa_result`, `design_reference`, `document`, `mention`) |
| `get_technical_decisions` | `project_id`, `query?`, `repository_id?`, `include_superseded?`, `limit?` (≤ 50) | decisions whose text matches every word (no vectors — BR-018) |
| `get_document` | `document_id`, or `project_id` + `path` (+ `repository_id` when several repositories hold the path) | document reference with `content` (≤ 24 000 characters, `content_truncated`), version, provenance |
| `get_related_entities` | `entity_type` (`task` · `requirement` · `pull_request` · `commit`), `entity_id` | the entity's label, and its tasks, requirements, pull requests, commits, QA results, decisions and documents, ≤ 20 each, with `linked_by`; `omitted` |

Annotations: `readOnlyHint: true`, `openWorldHint: false`.

**Errors.** A tool refusal is a tool result with `isError: true` whose text is `{ "error", "message" }`, never
an empty list: `not_found` (the entity, or its project, does not exist or the caller may not read it — the two are
not told apart, OQ-070), `forbidden` (the project is readable but this section is not; for a write tool also a
`read` token or a role that may not write), `ambiguous` (a path held by several repositories), `source_owned` (a
write to a field the record's source owns, with the field named), `unavailable` (a tool of a later release),
`internal`. Arguments that fail the input schema are a tool error from the SDK naming the
field.

## Write tools (1.1, T-064)

Every write needs a `write` token and the user's own project permission, runs in one transaction, is audited with
actor type `agent` and the user as actor, and is marked agent-generated (BR-012, OQ-050, OQ-146) until a person
accepts it over REST (`POST /api/tasks/:id/accept`, `/api/comments/:id/accept`, `/api/documents/:id/accept`; a
token may not accept). Annotations: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`.

| Tool | Input | Permission | Result | Stored as |
|---|---|---|---|---|
| `update_task_status` | `task_id`, `status` (canonical), `note?` | `task.write` | `{ task: { id, status, version, agent }, changed, comment_id }` | the task's next version with `via = agent`, the task's agent mark reset to unaccepted; the note as an agent comment. A status the task's source owns → `source_owned` (FR-8.3) |
| `add_project_note` | `project_id`, `text`, `task_id?` | `document.write`; with a task `comment.write` | `{ note: { type: document \| task_comment, id, … } }` | a `development_notes` document, `origin = agent`, titled by the text's first line (≤ 120 characters); with a task of the project an agent comment |
| `publish_progress` | `project_id`, `task_id?`, `summary`, `status?` | `task.write` | `{ event: { id, type, occurred_at } }` | a `progress.published` event (source `agent` / `mcp`, no integration), sync result `applied`; `status` is the agent's report and never changes the task |
| `create_change_request` | `requirement_id`, `title?`, `description`, `reason`, `impact[]`, `proposed?` | `change_request.create` | `{ change_request: { id, code, status: draft, requirement_id, base_version } }`; a requirement without an approved version → `invalid_arguments` | the project's next `CR-<n>`, a draft (`created_via = agent`, agent-generated until a person submits it, BR-012), titled `title` or the description's first line (≤ 120 characters); `proposed` (any of `title`, `description`, `acceptance_criteria`, `priority`) becomes the requirement's next version when the change request is approved (OQ-176); audited `change_request.created`, actor type `agent` |
| `submit_implementation_summary` | `task_id`, `summary`, `changed_files[]`, `pull_request?`, `commits[]?` | `task.write` | `{ event: { id, type, occurred_at }, implementation_summary: { id, created } }` | an `implementation.summary` event (source `agent` / `mcp`, sync result `applied`) and the task's summary record, linked to its pull request and commits; the same summary again (text, commits, pull request) is stored once, `created: false` (T-065, OQ-149) |

Event payloads carry `task_external_id` (the task's external id, or its id for a platform-native task) and
`task_id`.
