# Event envelope contract

**Version:** 1.2 (2026-12-22); envelope frozen at 1.0 (T-010)
**Changelog:** 0.1 initial draft from source §11.1 (FR-9.2). 1.0 frozen: ids are UUIDs, strict envelope,
`platform` not accepted, `repository_id` rule, six `git.*` types per FR-4.3, every v1 payload defined
(OQ-104 – OQ-106). 1.1 responses as built (T-037): every error body carries `message`, `issues` as `{ field,
message }`; 400 for a non-JSON content type or body and for `\u0000`; 403 for a paused integration or another
repository; batch refused whole; 202 while the queue is down (OQ-116 – OQ-119). 1.2 (2026-12-22, T-057): an older
supported `schema_version` is stored as received and upcast step by step to the current version before it is
applied (`upcasters.ts`); an event from a platform-distributed adapter outside its accepted versions is refused at
`source.adapter_version` (adapter-contract.md §Compatibility, OQ-123).
**Schema source:** `packages/contracts/src/events/` (`envelope.ts`, `payloads.ts`, `registry.ts`, `upcasters.ts`; canonical task and
document in `src/adapter/canonical.ts`); snapshots `packages/contracts/snapshots/event-envelope.schema.json` and
`event-payload.<event_type>.v<n>.schema.json`.

A change to the envelope needs a new major version of this contract. A change to a payload is a new
`schema_version` for its event type; supported older versions keep being accepted (FR-9.15).

Endpoint: `POST /api/integrations/events` — `Authorization: Bearer <integration token>` (OQ-021),
`Content-Type: application/json`. One envelope per request, or `{"events": [...]}` with 1–100 (`parseEventIntakeBody`).

## Envelope

The envelope is strict: an unknown top-level, `source` or `entity` key is rejected (OQ-106).

| Field | Type | Req. | Notes |
|---|---|---|---|
| `event_id` | string, 1–200 | yes | Sender-unique id. Dedup key is `(source.name, event_id)` within the integration (FR-9.6) |
| `event_type` | enum `EventType` | yes | see below |
| `schema_version` | integer ≥ 1 | yes | payload schema version for this `event_type` (FR-9.15) |
| `organization_id` | UUID | yes | must match the token's organization |
| `project_id` | UUID | yes | must match the token's project |
| `repository_id` | UUID \| null | no | required for every `git.*` event and every event whose `source.type` is `repository_adapter` |
| `source.type` | enum `repository_adapter` · `git_provider` · `agent` · `cli` · `manual` · `external_service` | yes | `platform` is stored for the platform's own events but never accepted here (OQ-106) |
| `source.name` | string, 1–200 | yes | e.g. `markdown-adapter`, `claude-code` |
| `source.adapter_version` | semver string | no | version of the adapter (FR-3.18) |
| `entity.type` | enum `task` · `document` · `requirement` · `decision` · `pull_request` · `commit` · `branch` · `release` · `qa_result` · `approval` · `note` | yes | |
| `entity.external_id` | string, 1–200 | yes | id in the source system |
| `occurred_at` | RFC 3339 timestamp with offset | yes | when it happened at the source |
| `sequence` | integer ≥ 0 | no | per-entity monotonic counter at the source; used by BR-005 ordering |
| `payload` | object | yes | validated against the schema for `(event_type, schema_version)`, only once the envelope is valid; an unsupported version fails at `schema_version`, payload issues at `payload.<path>` |

## Event types (v1)

Payload objects are loose: unknown keys are kept as received and stored (OQ-044, OQ-106). `?` = optional.
Timestamps are RFC 3339 with offset; a commit sha is 40 or 64 lower-case hex characters.

| `event_type` | Payload (v1) |
|---|---|
| `task.created` | canonical task (adapter-contract.md §Task) |
| `task.updated` | canonical task, every field optional: only what changed |
| `task.deleted` | `{}` |
| `documentation.updated` | canonical document (adapter-contract.md §Document) without `version`, which the platform assigns (OQ-106) |
| `documentation.deleted` | `{ path }` |
| `decision.published` | `{ title, context, decision, consequences, source }`; `source` = `{ type, path?, reference, url? }` (FR-2.14) |
| `progress.published` | `{ task_external_id?, summary, status?, details? }` — marked agent-generated (BR-012) |
| `implementation.summary` | `{ task_external_id, summary, changed_files[], pull_request?, commits[] }`; `pull_request` = PR number, `commits` = shas |
| `git.repository_connected` | `{ provider, external_id, full_name, default_branch }` |
| `git.branch_created` | `{ name }` |
| `git.push` | `{ ref, before, after, forced?, commits[] }`; `commits` = shas, each also sent as `git.commit_created` |
| `git.commit_created` | `{ sha, message, author, committed_at, branch, changed_files[], url? }` (FR-4.4); `author` = `{ name, email?, login? }` |
| `git.pull_request` | `{ action, number, title, body, head_branch, base_branch, head_sha?, author?, url, merged_at?, merge_commit_sha? }` (FR-2.7); `action` = `opened` · `updated` · `approved` · `changes_requested` · `merged` · `closed` |
| `git.release` | `{ tag, name, published_at, target_commitish, url }` (OQ-018, OQ-039) |

`git.*` events come from the GitHub mapping in github-integration.md (FR-4.3, OQ-105).

## Responses

| Code | Body | Meaning |
|---|---|---|
| 202 | `{ accepted: [event_id], duplicates: [event_id] }` | stored (and queued) or already known |
| 400 | `{ error: "validation", issues: [...] }` | envelope or payload invalid; nothing stored |
| 401 | `{ error: "unauthenticated" }` | token missing / invalid / revoked |
| 403 | `{ error: "forbidden" }` | scope mismatch (org / project / repository) |
| 503 | `{ error: "unavailable" }` | database down; sender retries |

Every error body also carries a human-readable `message`; `issues` are `{ field, message }` with `field` like
`payload.title` or, in a batch, `events.1.payload.title` (OQ-116). A content type other than `application/json`, a
body that is not JSON and a NUL character (`\u0000`) anywhere in it are `400`. A paused integration (OQ-117) and a
`repository_id` other than the integration's repository (OQ-118) are `403`. One refused event refuses the whole
batch; an event stored while the queue is down is still `202`, queued when the sender retries (OQ-119).
