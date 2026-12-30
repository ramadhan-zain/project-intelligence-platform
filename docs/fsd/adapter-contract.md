# Repository adapter contract

**Version:** 1.3 (2026-12-30); frozen at 1.0 2026-12-20 (T-011)
**Changelog:** 0.1 initial draft from source §4.2–§4.7 (FR-3.1–FR-3.12), config shape per OQ-016.
1.0 frozen: `.project-sync.yaml` v1 schema with strict objects and path-specific issues (OQ-110), canonical task
and document as written by T-010 (OQ-104), logical operation names and the modes that need them.
1.1 (T-057): §Compatibility, adapter versions accepted per platform version (OQ-123).
1.2 (T-096): `tasks.source: github_issues` is read: the GitHub Issues task adapter (OQ-174).
1.3 (T-124): `tasks.source: linear` with `tasks.linear.team` and `tasks.source: jira` with `tasks.jira.project` are
read with the project's task tracker credentials: the Linear and Jira task adapters (OQ-188).
**Schema source:** `packages/contracts/src/adapter/` (`project-sync.ts`, `canonical.ts`, `operations.ts`,
`compatibility.ts`);
snapshots `project-sync.schema.json`, `canonical-task.schema.json`, `canonical-document.schema.json`.

A breaking change to the config schema is a new `version` of `.project-sync.yaml`; a breaking change to the
canonical task or document is a new `schema_version` of its event payload (event-envelope-contract.md).

## Logical operations (FR-3.5)

| Operation | Needed in mode | Input → output |
|---|---|---|
| `discover()` | pull, hybrid | repository at commit → list of sources (tasks, docs, decisions, requirements) |
| `getTasks()` | pull, hybrid | task source → canonical tasks |
| `getDocuments()` | pull, hybrid | doc sources → canonical documents |
| `getRequirements()` | optional | → requirement candidates (never auto-approved, BR-011) |
| `getDecisions()` | optional | → technical decisions |
| `normalize()` | all | external item → canonical entity |
| `publishEvent()` | push, hybrid | canonical change → envelope (event-envelope-contract.md) |
| `resolveReference()` | all | canonical entity → source location (path, anchor, URL) |
| `healthCheck()` | all | → `{ status: ok | degraded | down, detail }` |

Built-in adapters (Markdown tasks, docs discovery) implement these in `apps/worker` (OQ-034). Custom
adapters may implement only `publishEvent()` by posting envelopes.
Markdown tasks: `parseMarkdownTasks()` in `apps/worker/src/adapters/markdown-tasks/` (`getTasks()` for one file;
entry shapes, anchors and diagnostic codes: OQ-120).
Documentation: `discoverDocuments()` in `apps/worker/src/adapters/docs-discovery/` (`discover()` + `getDocuments()`;
precedence, blob-sha skip and diagnostic codes: OQ-121).
Decisions: `discoverDecisions()` in `apps/worker/src/adapters/decisions/` (`getDecisions()`; ADR sections, folders
and removed files: OQ-122).
GitHub Issues: `issuesToTasks()` in `apps/worker/src/adapters/github-issues/` (`getTasks()` + `normalize()` over the
issues the provider reader lists; with `tasks.source: github_issues` the `tasks.mapping.status` keys are issue
labels, `open`, `closed` and `not_planned`; external ids `#<number>`, task id pattern `#\d+`: OQ-174).
Linear and Jira: `linearIssuesToTasks()` and `jiraIssuesToTasks()` in `apps/worker/src/adapters/linear/` and
`…/jira/` over `trackerIssuesToTasks()` (`adapters/tracker-tasks/`): the team's or project's issues read with the
project's credentials (`sync/trackers.ts`); with `tasks.source: linear` or `jira` the `tasks.mapping.status` keys are
status names, else the state type (Linear) or status category (Jira) decides; external ids the issue keys
(`ENG-12`), task id pattern `<KEY>-\d+`; diagnostic `credentials_missing` without credentials (OQ-188).
In code: `ADAPTER_OPERATIONS`, `ADAPTER_OPERATION_MODES`, `adapterOperationsFor(mode)`.

## `.project-sync.yaml` v1 (OQ-016)

| Key | Type | Req. | Notes |
|---|---|---|---|
| `version` | `1` | yes | |
| `platform.project_id`, `platform.integration_id` | string | yes | |
| `repository.name`, `repository.default_branch` | string | yes | |
| `synchronization.mode` | `push` · `pull` · `hybrid` | no | default `hybrid` (FR-3.8) |
| `synchronization.events` | list of event types | no | default all |
| `tasks.source` | `markdown` · `json` · `github_issues` · `linear` · `jira` · `none` | no | |
| `tasks.path` | string | if markdown/json | not used by `github_issues`, `linear`, `jira` |
| `tasks.linear.team` | key (`ENG`: `[A-Z][A-Z0-9_]{0,19}`) | if linear | the Linear team whose issues are the tasks |
| `tasks.jira.project` | key (`SHOP`) | if jira | the Jira project whose issues are the tasks; the site is the project's credentials', never the file's |
| `tasks.mapping.id_pattern` | regex string | if markdown | e.g. `TASK-\d+` |
| `tasks.mapping.title` | `heading` · `line` | no | default `heading` |
| `tasks.mapping.description` | `body` · `none` | no | |
| `tasks.mapping.status` | map external → canonical status | no | unknown external values → `todo` + warning in diagnostics |
| `documentation.sources[]` | `{ path, type }` (path may be a glob) | no | `type` = document category, default by discovery |
| `decisions.path` | string | no | folder of ADR-style Markdown |
| `activity.include_commits`, `activity.include_pull_requests` | bool | no | default true |

Every object is strict: an unknown key is an issue at its own path (OQ-110). The schema validates the parsed
YAML and applies no defaults; the consumer applies them. `parseProjectSyncConfig(value)` returns issues as
`{ path, message }` with paths like `tasks.mapping.status.pending` or `documentation.sources[1].path`.
`documentation.sources[].type` is any string; an unknown category is kept as `custom` with
`metadata.original_type` (`normalizeDocumentCategory`, FR-3.12). Adapters without the file are valid (FR-3.4):
no field of the canonical schemas or the envelope refers to it.

Without the file, discovery falls back to conventions (FR-3.14): `CLAUDE.md`/`AGENTS.md` →
`agent_instructions`; `README.md` → `overview`; `docs/**/architecture*.md`, `system-design*.md` →
`architecture`; `*requirements*.md`, `*specification*.md` → `requirements`/`specification`;
`BACKLOG.md`, `TASKS.md` → task source candidates (reported, not parsed, until mapped).

## Canonical task (FR-3.9, FR-3.10)

| Field | Type | Notes |
|---|---|---|
| `external_id` | string | |
| `title` | string | |
| `description` | string \| null | |
| `status` | canonical status | mapped |
| `original_status` | string | source value, kept as metadata |
| `priority` | `low` · `medium` · `high` · `urgent` \| null | |
| `type` | `task` · `bug` | OQ-013 |
| `assignee.external_id` | string \| null | |
| `labels` | string[] | |
| `source` | `{ type, path?, reference, url? }` | FR-2.14 |
| `relationships` | `{ requirement_ids[], parent_task_id? }` | |
| `updated_at` | timestamp | |

## Canonical document (FR-3.11, FR-3.12)

| Field | Type | Notes |
|---|---|---|
| `external_id` | string | stable per source path |
| `title` | string | first heading or filename |
| `type` | document category | unknown → `custom` + `metadata.original_type` |
| `format` | `markdown` · `json` · `text` | |
| `content` | string | |
| `source` | `{ repository_id, path, branch, commit_sha }` | |
| `visibility` | `organization` · `project` · `shared` · `private` | |
| `version` | integer | platform-assigned on change |
| `updated_at` | timestamp | |

## Compatibility (FR-3.18, FR-3.21, FR-9.15)

Adapters are versioned on their own (FR-3.18) and send `source.adapter_version`. Two rules decide whether an event
is accepted, both checked at intake (`IntakeEvent`):

1. **Payload version.** Every `schema_version` in `EVENT_PAYLOAD_SCHEMAS` is accepted. The payload is stored as
   received; the processor upcasts it one version at a time to the current one (`upcastPayload`, `EVENT_UPCASTERS`
   in `packages/contracts/src/events/upcasters.ts`), so an adapter that still sends an older version keeps working
   and the repository restructures nothing. A new payload version ships with the upcaster from the previous one
   (`missingUpcasters()` guards it). Dropping an old version is a breaking change for the adapters that send it.
2. **Adapter version.** An adapter the platform distributes is accepted only in the range below; anything else is
   refused at `source.adapter_version` with the supported range in the message. Custom and third-party adapters
   are not in the table: they are accepted on rule 1 alone.

| Platform version | Adapter (`source.name`) | Accepted `adapter_version` | Payload versions |
|---|---|---|---|
| 0.x | `pip-sync` (CLI and Claude Code hooks, T-049) | `>= 0.1.0` and `< 1.0.0` when sent | every type at v1 |
| 0.x | any other (custom scripts, third parties) | any semantic version, or none | every type at v1 |

In code: `ADAPTER_COMPATIBILITY`, `adapterVersionProblem(name, version)` (`src/adapter/compatibility.ts`). A
platform release that changes the table says so in the CHANGELOG under **Deployment**. Built-in adapters running
in `apps/worker` (Markdown tasks, documentation, decisions) ship with the platform and are always compatible.
