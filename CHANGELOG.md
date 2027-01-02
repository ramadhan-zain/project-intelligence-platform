# Changelog

All notable changes to this project are documented here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
**One version for the whole repository** (D-003): every manifest carries the same `version`, released as
git tag `vX.Y.Z`. A version bump and its changelog entry land in the same pull request.

## [Unreleased]

### Added

- **Bootstrap:** requirements spec with 187 traced IDs, open questions and decisions registers, architecture
  and contract drafts, 99 tasks across all phases, pnpm TypeScript monorepo skeleton (web, api, worker, mcp,
  contracts, domain, db), dev / test / prod Compose stacks, CI, guard tests, runbooks.
- **Database foundation:** Drizzle migrations (`make db-migrate`), non-owner app role `pip_app` without
  BYPASSRLS, `withTenant(ctx, fn)` setting `app.org_id` / `app.user_id` per transaction for RLS [T-020].
- `make dev`: PostgreSQL and Redis in Docker, apps on the host with watch [T-020].
- **Tenancy schema:** organizations, users, organization and project members, projects, repositories and
  repository integrations; RLS on every tenant table, composite keys keep children inside their organization,
  users see their own memberships across organizations (OQ-041) [T-021].
- `make db-schema` renders `docs/db-schema.md` from the latest migration snapshot; `pnpm db:generate` creates
  migrations [T-021].
- **Task schema:** tasks with source reference and provenance, task versions, comments, dependencies and
  milestones, with RLS; `createTask` / `updateTask` write a version row in the same transaction; tasks are unique
  per project, source and external id (OQ-043) [T-022].
- **Event and audit schema:** project events deduplicated per integration, source and external event id
  (`recordEvents`), sync results, dead-letter events and an audit log the app role can only append to, all with
  RLS (OQ-044) [T-024].
- **Document and decision schema:** project documents with origin, visibility and source reference, an
  append-only version history written by `createDocument` / `updateDocument`, technical decisions with source
  reference and author, and document links, all with RLS (OQ-045) [T-023].
- **Secrets and tokens:** integration secrets encrypted with AES-256-GCM under a key id, bound to their row;
  integration and API tokens shown once and stored only as SHA-256 hashes, resolved before a tenant context by
  two lookup functions that skip revoked, expired and suspended-member tokens; secrets and tokens log as
  `[redacted]` (OQ-046) [T-027].
- `make db-rotate-secrets` re-encrypts every integration secret under the current `SECRETS_ENCRYPTION_KEY`;
  older keys stay readable from `SECRETS_ENCRYPTION_PREVIOUS_KEYS` [T-027].
- **REST base contract:** routes defined once in `packages/contracts` (validated by the API, documented as
  OpenAPI 3.1 in `apps/api/openapi.json`, typed in the client); one error envelope `{ error, message, issues?,
  current? }` for every error response; cursor lists `{ items, next_cursor, total? }` with repeated filters and
  `?sort=-field`; typed client `createClient().call(route, …)`; REST contract frozen at 1.0 [T-012].
- `make schemas` also writes `apps/api/openapi.json` [T-012].
- **Permission evaluation:** pure `can(actor, action, resource)` in `@pip/domain` for the organization and
  project role matrix and project shares; shared-organization clients get only what the share grants, never
  internal activity or private documents, and a share never reaches beyond its project (OQ-051 – OQ-054) [T-017].
- **Authentication:** sign-up creates the user, a password account, an organization and its owner membership in
  one transaction; sign-in with e-mail and password or GitHub (a new GitHub user names an organization first);
  database sessions in an httpOnly `pip_session` cookie (`__Secure-` and `Secure` in production) that sign-out
  deletes; `GET /api/auth/session` returns the user and their memberships; auth routes rate-limited per client
  address with `429 rate_limited`; new error codes `invalid_credentials`, `email_taken`, `rate_limited`; REST
  contract 1.1 (OQ-055, OQ-057 – OQ-059) [T-030].
- **Invitations:** owners and admins invite by e-mail, list, resend and revoke invitations; the link is
  returned once on create and resend and only its token's hash is stored; an invitee reads, accepts (joins that
  organization only, e-mail marked verified) or declines the link; sign-up with `invitation_token` joins the
  inviting organization and creates none; expired, revoked, declined or used links answer
  `410 invitation_unavailable`; new error codes `email_mismatch`, `already_member`, `invitation_exists`,
  `invitation_unavailable`; REST contract 1.2 (OQ-055, OQ-056, OQ-061 – OQ-064) [T-119].
- **Password reset:** `POST /api/auth/password/forgot` e-mails a one-use link valid 1 hour (always `204`);
  `POST /api/auth/password/reset` sets the new password and signs out every session of the user; reset tokens
  and OAuth state stored only as hashes (OQ-060, OQ-065, OQ-066) [T-119].
- **Mailer:** SMTP from `SMTP_URL` / `MAIL_FROM`, or a capture transport that logs and keeps each message when
  `SMTP_URL` is empty (OQ-056) [T-119].
- **Organizations and members:** any active member reads the organization and its members list (filter by `q`,
  `role`, `status`; sort; paged with `total`); owners and admins rename the organization and change its slug
  with `If-Match`, change member roles, suspend, reactivate and remove members; only an owner changes an owner
  or grants owner, and the last active owner cannot be demoted, suspended or removed; every membership change
  is written to the audit log; new error codes `slug_taken`, `last_owner`, `member_in_use`; REST contract 1.3
  (OQ-067 – OQ-069) [T-031].
- **Projects and project members:** owners and admins create projects with the FR-1.3 fields; the list shows
  only projects the caller may read (filter by `q`, `status`, `mine`; sort; paged with `total`; archived hidden
  unless asked); owners, admins and the project's managers change projects with `If-Match` and add, re-role and
  remove project members; each response reports the caller's `permissions`; every project and project-member
  change is written to the audit log; REST contract 1.4 (OQ-070 – OQ-074) [T-032].
- **Repositories:** anyone who reads a project lists its repositories; owners, admins and the project's managers
  register several GitHub repositories to one project (`owner/name`, URL, default branch, default `main`);
  integration status and last sync time are read-only; one repository is registered once per organization
  (`409 already_registered`); every registration is written to the audit log; REST contract 1.5
  (OQ-075 – OQ-077) [T-033].
- **Create an organization:** any signed-in user creates another organization (`POST /api/organizations`) and
  becomes its owner; the slug is used as given (`409 slug_taken` if in use) or derived from the name; creation is
  written to the audit log; REST contract 1.6 (OQ-078) [T-120].
- **Audit log:** owners and admins read their organization's audit log (`GET /api/organizations/:orgId/audit-log`,
  newest first, filter by action, actor, project, target and date range); every audited action is listed in
  `AUDIT_ACTIONS` and checked by one test; invitations (create, resend, revoke, accept), integration secrets (set,
  replaced) and integration and API tokens (create, revoke) are now audited, as is the organization a sign-up
  creates; entries never hold a secret, token, hash or link; REST contract 1.7 (OQ-079, OQ-080) [T-039].
- **Realtime stream:** `GET /api/events/stream?project_id=` sends a project's changes as Server-Sent Events,
  fed by PostgreSQL `NOTIFY project_changes` that writers queue with `notifyProjectChange` in their transaction
  (delivered on commit only). Opening needs read access to the project; each message is checked again against
  the session and current grants (private documents reach only their author), and sign-out or lost access ends
  the stream; heartbeat every 25 s; REST contract 1.8 (OQ-081–OQ-085) [T-038].
- **Authority and conflict rules:** pure `resolveChange` in `@pip/domain` decides per field whether an incoming
  change is applied, skipped (stale, unchanged, derived source) or a conflict for review, from a per-entity /
  per-field authority table with per-integration overrides; orders by source `sequence` before `occurred_at`
  and only between changes of the owning source; agent sources never overwrite authoritative fields; every
  field gets a result record (BR-002 – BR-006, OQ-086 – OQ-090) [T-016].
- **Task API:** list (filters, sort, total) and counts per status / assignee / repository / milestone, create
  platform-native tasks, read with dependencies, per-field ownership, lock reasons and `editable_fields`, change with `If-Match`; a changed value of a field the task's source owns answers
  `422 source_owned` naming owner and source path, per the authority table and the integration's overrides;
  history with before / after per field and actor; comments; dependencies with duplicates and cycles refused
  (`409 dependency_exists`, `409 dependency_cycle`); every write queues `task.changed`; REST contract 1.9
  (FR-5.1 – FR-5.5, FR-8.3, OQ-091 – OQ-095) [T-034].
- **Progress rules and risk flags:** pure `computeProgress` in `@pip/domain` with the task-count rule (done ÷
  all − cancelled) and a priority-weighted rule, each returning rule, formula, inputs and value (null when nothing
  is left to count); `detectRisks` flags overdue tasks, tasks blocked over a threshold, passed milestones with
  open tasks and long-pending approvals, each with its rule and inputs, thresholds per project; no rule takes
  Git activity (FR-6.7, BR-008, BR-016, OQ-006, OQ-014, OQ-096 – OQ-098) [T-018].
- **Activity timeline:** `GET /api/projects/:projectId/activity` lists a project's events newest first with
  filters by repository, entity type, source type and date range and a keyset cursor; each entry names the
  platform task or document it concerns, its source, repository, actor and summary; a private document's events
  reach only its author and sync results only project managers; REST contract 1.10 (FR-1.8, OQ-099, OQ-100)
  [T-036].
- `.node-version` pins Node 22.21.1 for local and CI; `pnpm typecheck` also type-checks the tests, so type
  assertions in tests are enforced [T-118].
- Dependency rule: provider SDKs (Git hosts, task and documentation tools, LLMs) only under `providers/` or
  `adapters/`; `apps/web` importing `@pip/db` is now caught even when the import does not resolve [T-107].
- **Task id extraction:** pure rules in `@pip/domain` find task ids in branch names, commit messages and pull
  request text with one id pattern per integration, keep one link per task by precedence (manual > adapter >
  convention), keep manual and adapter links through re-extraction and honour manual unlinks (FR-4.6, BR-017,
  OQ-101) [T-015].
- **Status mapping:** `mapStatus` in `@pip/domain` maps an external task status to a canonical one through
  the adapter's mapping (exact, then case- and spacing-insensitive), keeps the original value and falls back to
  `todo` with a diagnostics warning instead of guessing (FR-3.10, AC-3, OQ-102) [T-014].
- **Branch states:** `deriveBranchState` in `@pip/domain` reports a task's canonical status beside its Git
  stage (active branch, merged into the default branch, released), never lets a commit, merge or release mark
  it done, and keeps unmerged branch work from counting as completed (FR-4.9, BR-007, BR-009, BR-010, OQ-103)
  [T-013].
- Fixture repositories `tests/fixtures/repos/repo-a` and `repo-b` in the two source §4.1 structures, with
  different task conventions, one configured and one not, for adapter and end-to-end tests [T-006].
- Guard test for the 80 % coverage gate over contracts and domain: lowering a threshold needs a D-number
  [T-100].
- **Event envelope contract 1.0:** envelope and every v1 payload schema in `@pip/contracts` (14 event types,
  six `git.*` per FR-4.3), payloads resolved by `(event_type, schema_version)` with a clear issue for an
  unsupported version, `parseEventIntakeBody` for one envelope or a batch of up to 100, canonical task and
  document schemas, JSON Schema snapshots per payload version (FR-9.2, FR-9.15, OQ-104–OQ-106) [T-010].
- **Adapter contract 1.0:** `.project-sync.yaml` v1 schema with path-specific issues and unknown keys rejected
  (OQ-016, OQ-110), unknown document categories kept as `custom` with `metadata.original_type`, the nine logical
  adapter operations and the modes that need them; JSON Schema snapshots of the config, canonical task and
  canonical document [T-011].
- **Collaboration schema:** requirements with versions (an approved version can no longer change), change
  requests, design references, approvals on `(entity_type, entity_id)`, QA results on a task and/or requirement,
  and project shares with the FR-10.4 permission flags and `revoked_at` [T-026].
- **Git activity schema:** branches, commits with their changed files, pull requests with an append-only status
  history, and releases per repository, none required (FR-2.13); task links to commits, pull requests and
  branches recording their source (`manual`, `adapter`, `branch`, `description`, `message`) with manual
  suppression, and decision links to the commit or pull request that implements them, all with RLS (OQ-109)
  [T-025].
- **Document API:** list, create and edit native Markdown documents, read any document the caller's visibility
  allows (`private` = its creator), version history, line diff between two versions, restore as a new version and
  delete (both audited, creator or manager); synchronized documents answer `422 source_owned` to writes [T-035].
- **Milestones, schedule and progress:** milestones with done / total and a late flag (managers create and change
  them); a Gantt schedule whose bars start at the task's start date or its first move to in progress, with
  dependency edges; project progress with its rule, inputs, tiles, blocked tasks and a 12-week trend, and a
  per-project rule (task count or priority-weighted) that changes the figure; the project list now shows progress
  [T-117].
- **Web app shell:** sign in (e-mail and password or GitHub), sign up with a new organization, forgot and reset
  password, invitation acceptance; organization and project switcher, project list and project page that update
  live from the project's change stream; browser smoke tests (`make test-e2e`) [T-070].
- **Organization admin screen:** owners and admins rename the organization and change its slug, invite members by
  e-mail (several at once), resend or revoke invitations, change roles, suspend, reactivate and remove members;
  other members neither see nor open it [T-071].
- **Activity timeline screen:** a project's events by day with repository, entity, source and date filters kept in
  the URL, "Load older", and a live "n new events · Show" banner [T-075].
- **Document screens:** browse documents by category, origin and repository; read them with their source and
  provenance markers (Generated and Agent content visibly marked); write native Markdown documents with Write /
  Preview; compare any two versions side by side or inline and restore one as a new version [T-074].
- **Worker runtime:** every queue job runs in its organization's tenant scope; a job without `organization_id`
  is refused. Failed jobs retry 5 times with exponential backoff from 2 s, then land in `dead_letter_events`
  with their error; `make replay-dead-letters [ORG=<uuid>] [QUEUE=<name>]` re-enqueues them once. Jobs check
  permissions with the API's evaluator (FR-9.11, FR-9.12, NFR-10) [T-050].
- **Event processor:** the worker applies `task.created`, `task.updated` and `task.deleted` events field by field
  under the authority rules, writing the task, a version row naming the event, the event's one sync result and the
  realtime change in one transaction; a deleted task becomes `cancelled`. Conflicting fields are kept for review
  in `sync_conflicts`; an event already processed is not applied twice; a dead-lettered event records `failed`
  until its replay. Other event types are recorded as `skipped` until their handlers land (FR-9.8, FR-9.9,
  BR-006, AC-5, AC-6, AC-8) [T-051].
- **Event intake:** `POST /api/integrations/events` takes one envelope or a batch of up to 100 with an integration
  token, validates envelope and payload, accepts only the token's own organization, project and repository (and
  no paused integration), stores each event once with its payload as received and queues it for the worker,
  answering `{ accepted, duplicates }`. Errors follow the event contract (400 / 401 / 403, 503 while the database
  is down); a batch with one refused event stores nothing; an event stored while Redis is down is queued when the
  sender retries (FR-9.3–FR-9.7, FR-3.6, NFR-7, OQ-116–OQ-119) [T-037].
- **Markdown task adapter:** reads a task file with its `tasks.mapping` (id pattern, heading or list-item
  entries, body as description, status mapping) into canonical tasks whose source reference points at the
  heading anchor or line; entries it cannot read, duplicate ids and unmapped or missing statuses are reported as
  diagnostics instead of being dropped (FR-3.13, FR-3.10, AC-2, AC-3, OQ-120) [T-046].
- **Documentation discovery:** finds a repository's documents from `documentation.sources` or, without them, from
  the conventions (`CLAUDE.md` / `AGENTS.md`, `README.md`, architecture, system design, requirements and
  specification files), yields canonical documents with category, path, branch, commit and blob sha, keeps unknown
  categories as `custom`, skips files whose blob sha is unchanged and reports `BACKLOG.md` / `TASKS.md` as task
  source candidates (FR-3.14, FR-3.11, FR-3.12, AC-4, OQ-121) [T-047].
- **Decisions discovery:** reads ADR-style Markdown files from `decisions.path` or a conventional ADR folder into
  technical decision records (title, context, decision, consequences, status and author as written) with source
  references; free-form files keep their whole body as the decision, unchanged files are not read again, and a
  removed file marks its decision superseded instead of deleting it (FR-3.5, FR-2.5, OQ-122) [T-048].
- **Schema version compatibility:** older supported payload versions are stored as received and upcast one
  version at a time before the worker applies them; event intake refuses an event from a platform-distributed
  adapter (`pip-sync`) whose `adapter_version` this platform does not accept, naming the supported range; the
  compatibility table is in `adapter-contract.md` (FR-9.15, FR-3.21, FR-3.18, OQ-123) [T-057].
- **Sync conflict review:** `GET /api/projects/:projectId/conflicts` lists the conflicts the event processor kept
  (open ones, or all with `?resolved=true`, newest first, paged) and `POST …/conflicts/:conflictId/resolve` marks one
  resolved by the caller, audited as `sync_conflict.resolved`, without changing the stored value; both for project
  managers (BR-006, FR-9.9, OQ-124) [T-121].
- **Initial synchronization:** a `sync` job reads a newly connected repository at the head of its default
  branch: `.project-sync.yaml`, Markdown tasks (applied as `task.created` events through the event processor),
  documents, decisions, commits of the last 30 days and open pull requests, in one transaction; a second run
  changes nothing, and the repository becomes `active` with `last_synced_at` set (FR-3.15, FR-3.7, OQ-125–OQ-129).
  Repositories are read through a reader port; the GitHub reader comes with T-040, so `sync` jobs are refused
  until then [T-052].
- **Full resync and integration health:** `POST /api/repositories/:repositoryId/sync` queues a full resync of each
  integration that is not paused, audited as `integration.sync_requested`; it reads every file again and marks what
  is gone from the source without deleting it: a task is cancelled through a `task.deleted` event, a document or
  decision gets `source_removed_at`, cleared when its file comes back. Every sync is stored as a run with its counts
  and diagnostics (unmapped statuses, unparseable entries, unreadable files); a sync job that fails for good is
  stored as a failed run and sets the integration to `error`. `GET /api/repositories/:repositoryId/health` shows
  each integration's health (`ok`, `degraded`, `down`) with its reasons, adapter version, latest runs and
  diagnostics, for project managers. Each run records the built-in adapter version and the integration keeps it
  (FR-3.17, FR-3.18, FR-3.19, OQ-130–OQ-134) [T-054].
- **No LLM on sync:** dependency rule `no-llm-on-sync` keeps LLM SDKs and `llm/` modules out of the sync path
  (worker processors, sync and adapters, `@pip/domain`, `@pip/db`); an integration test syncs both fixture
  repositories with LLM variables unset and outbound network refused (NFR-3, AC-18) [T-103].
- **Retention:** a daily worker job (03:30 UTC) drops raw event payloads after 180 days (metadata kept; a payload
  an unreplayed dead letter needs is kept), prunes audit entries after 2 years (never under one, enforced by the
  database) and sync runs after 180 days except each integration's latest 10; periods from `RETENTION_*`,
  `RETENTION_DRY_RUN=true` only counts; counts logged per organization (NFR-14, OQ-023, OQ-135) [T-056].
- **Project and repository screens:** owners and admins create a project from the project list, which now
  searches, filters by status and "my projects", sorts by last activity, name or target date, and shows manager,
  target date, role and repository count; project settings edit the project, its progress rule and its members
  (add, change role, remove); the repositories tab registers GitHub repositories (owner/name or URL), and for
  project managers shows each integration's health with reasons, latest run, last errors and diagnostics, with
  an audited _Full resync_ (FR-1.3, FR-1.6, FR-3.19) [T-072].
- **`pip-sync` CLI** (`packages/cli`): posts progress, task status and implementation summaries with an
  integration token, checked against the event contract before sending, retrying a 503 with backoff; `pip-sync
  hook` turns a Claude Code hook event into agent progress carrying only the hook and tool names. Setup and the
  `.claude/settings.json` snippet: `docs/integrations/claude-code.md` (FR-8.6, OQ-022) [T-049].
- **GitHub webhook fixtures** (`tools/github_mock/fixtures/`): one payload per consumed event and action, from
  documented example payloads adjusted to the two sample repositories, with a manifest of event, action,
  delivery and source; `make test` checks they carry the fields the mapping reads and placeholder data only.
  `send.ts` takes the event from the manifest (D-010) [T-003].
- **GitHub mock:** `make mock-github-<fixture>` posts one signed webhook fixture, `make mock-github-replay` all of
  them in manifest order, and `make mock-github-serve` serves the sample repositories through the GitHub REST
  endpoints a pull sync reads (repository, branch, commit, tree, contents, compare, pull requests), with Git blob
  ids; integration tests use it with no network to github.com [T-045].
- **API tokens:** users create, list and revoke personal API tokens (`/api/tokens`, read or read-write scope,
  shown once); a token acts as its user within its organization only, read-only tokens refuse writes, and the
  MCP endpoint answers `401` without a live one (FR-8.5, NFR-17, OQ-137) [T-062].
- **Repository edit and removal:** project managers change a repository's default branch (`PATCH`, optimistic
  version) and remove it (`DELETE`): its integrations are paused, their tokens revoked, its records kept as
  read-only history, and the same repository can be registered again; both audited (FR-1.6, OQ-077) [T-122].
- **GitHub App intake:** `POST /api/webhooks/github` verifies the signature before parsing, stores branch, push,
  commit, pull request, review and release events once per delivery for every organization that connected the
  repository, and connects or pauses integrations on installation events, queuing the first sync; the worker
  reads repositories through the App's installation token. User guide `docs/integrations/github.md`
  (FR-4.1–FR-4.3, NFR-9, OQ-138) [T-040].
- **Incremental and scheduled sync:** a push to the default branch re-reads only what changed since the last
  synchronized commit, and every 6 hours a consistency pull catches what webhooks missed; new integrations are
  hybrid (FR-3.16, FR-3.8, OQ-139) [T-053].
- **Two repositories, one project:** an end-to-end test connects both sample repositories through the webhook
  and the GitHub mock and checks the task board and documents show both, each read by its own conventions
  (FR-1.7, AC-1, AC-2) [T-102].
- **Context engine:** project overview, repository context, tasks by status, recent activity, related
  requirements of a task and technical decisions as bounded, provenance-marked answers from records only, with
  the caller's grants, for the coming REST and MCP endpoints (FR-7.1–FR-7.4, NFR-5, OQ-140) [T-060].
- **Commit and branch sync:** GitHub branch-created, push and commit events store branches with their head and
  commits with their changed files, once per repository and sha however often they arrive; a late push never moves
  a branch back, and a push to all zeros marks the branch deleted (FR-4.3, FR-4.4, FR-4.8, OQ-141) [T-041].
- **Pull request sync:** pull request events keep each pull request's state and its full status history (opened,
  updated, approved, changes requested, merged, closed); GitHub's time and the action order decide the state, not
  arrival order; a merge is announced as `pull_request.merged` on the realtime stream (FR-4.5, OQ-142) [T-042].
- **MCP read tools:** the MCP server serves the eight read tools of MCP tools contract 1.0 over Streamable HTTP
  with an API token: project overview, repository context, tasks, recent activity, requirements, technical
  decisions, documents and related entities, each item with its provenance; what the token's user may not read is
  a tool error. User guide `docs/integrations/mcp.md` (FR-8.1, AC-14, AC-15, AC-19, OQ-143) [T-063].
- **Sync recovery:** every 5 minutes the worker hands stored events that never got a sync result back to the
  queue (those stored while Redis was down, and those whose job was lost) and re-queues initial syncs that never
  ran; a worker killed mid-job is taken over without applying anything twice (FR-3.20, AC-7, OQ-144) [T-055].
- **Task association:** branches, commits and pull requests are linked to the tasks their name, message, head
  branch, title or description names, with the source of each link (manual > adapter > branch > description >
  message); a task that arrives after the activity naming it is linked when it is created; `GET/POST/DELETE
  /api/tasks/:taskId/links` lists, adds and removes links by hand, and a removed link is never re-created by a
  naming convention (FR-4.6, FR-4.7, BR-017, OQ-101, OQ-145) [T-043].
- **Release detection and branch states:** a published release records the known commits reachable from its tag,
  each with the first release that contains it; a pull request merged into the default branch marks its branch
  merged; a task's `delivery` (canonical status, active branch, merged, released, completed) is derived from its
  links, so work only on an open pull request is never complete (FR-4.9, BR-007, OQ-018, OQ-103, OQ-145) [T-044].
- **MCP write tools:** with a `write` token an agent updates a task's status (with a note), adds a project or task
  note, publishes progress to the activity timeline and submits implementation summaries; a status the task's
  source owns is refused with the reason (`source_owned`); `create_change_request` answers `unavailable` until
  release 4. Every write is audited with actor type `agent` (MCP tools contract 1.1; FR-8.2, FR-8.3, OQ-146) [T-064].
- **Agent-generated marks:** what an agent writes (MCP, or REST with an API token) carries
  `agent { changed_at, accepted_at, accepted_by }` on tasks, comments and documents, history shows actor `agent`,
  and the read tools give it `agent_generated` provenance until a person accepts it with
  `POST /api/tasks|comments|documents/:id/accept` (audited; tokens may not accept) (BR-012, AC-17, R-17, OQ-050) [T-064].
- **Tenant isolation suite:** two organizations with the same records; one's owner, with a session and with an API
  token, calls every REST route and MCP tool with the other's ids (404 / `not_found`, nothing of it in any answer,
  none of its rows changed), streams changes, runs event and sync jobs in its own scope with the other's ids, and
  reads, updates and deletes every tenant table as the app role. Coverage checks fail when a route or tool is added
  without a case (NFR-6, NFR-10, FR-10.2, AC-19, AC-26) [T-101].
- **Context caching:** the MCP read tools serve repeated questions from a PostgreSQL cache. Any change to a record an
  answer read (task, document, decision, requirement, git item, event, repository, member) invalidates it in the
  same transaction, and only the answers that read that kind of record. Entries are per organization and per caller
  standing, and live at most 5 minutes (FR-7.8, NFR-4, OQ-147) [T-061].
- **Context REST routes:** every MCP read tool has a REST equivalent under `/api/projects/:projectId/context`
  (`overview`, `repositories/:id`, `tasks`, `activity`, `requirements`, `decisions`, `documents`, `related`), with a
  session or an API token, answering the same payload through the same handlers; new error `409 ambiguous`
  (REST contract 1.20; FR-8.4, NFR-11, OQ-148) [T-066].
- **Fault-injection tests:** an initial sync running as a BullMQ job is hit mid-sync by a GitHub outage, a dropped
  PostgreSQL connection, a dropped Redis connection, and a dead worker whose stalled job another worker takes over.
  Each scenario ends with the records of a fault-free run (tasks, documents, decisions, versions, events), through
  a TCP fault proxy only the worker under test connects through (AC-7) [T-105].
- **UAT data set and script:** `make uat-seed` builds two organizations, seven people in their roles, a project
  shared between them and two synchronized repositories with different layouts and task conventions on a fresh
  stack; `make uat-mock` serves those repositories to the worker. `docs/uat/UAT.md` has setup, steps and expected
  results for every acceptance criterion [T-106].
- **Implementation summaries:** what an agent or developer implemented for a task, linked to the task, its pull
  request and commits; the same summary through REST (`GET/POST /api/tasks/:taskId/implementation-summaries`), MCP
  `submit_implementation_summary` (now with `commits[]`) or an `implementation.summary` event is one record. Summary
  events skipped before this release are replayed (REST contract 1.21, MCP tools contract 1.2; FR-8.7, OQ-149)
  [T-065].
- **Task board and task detail:** the board lists every task of a project across its repositories as a list or a
  Kanban board, with search, repository, status, assignee, milestone, priority, type, label and blocked filters kept
  in the URL. A card moves by drag or keyboard where the platform owns its status; a source-owned card shows why it
  cannot. Task detail edits platform-owned fields in place, shows locked fields with their reason, provenance,
  dependencies, Git links with manual linking, implementation summaries, sync conflicts for managers, comments
  with _Accept_ for agent ones, and history (FR-5.2, FR-5.12, FR-4.7, AC-9, AC-10, AC-20) [T-073].
- **Task board follow-ups:** a row or card opens the task as a side sheet over the board (_Expand_ opens the full
  page); an _Agent only_ filter (`agent=true` on the task list and counts, REST contract 1.22); assignee and
  priority change in list rows where the task allows it; a change that arrives while a field is being edited
  shows "Updated by <actor>" with _Reload_ / _Keep mine_ instead of overwriting the input (FR-5.12, BR-012)
  [T-123].
- **PM overview:** progress with the rule and inputs that produced it in "How this is counted", with the counted
  tasks on demand; tiles, a summary sentence, distribution by status, assignee and repository that opens the board
  filtered, milestones with late flags, blocked tasks and the weekly done trend; a milestone filter scopes the page
  (FR-6.2, FR-6.7, AC-13) [T-077].
- **Gantt view:** tasks as bars from start to due date grouped by milestone, milestone targets, a today line and
  dependency arrows; derived starts hatched, due-only tasks as markers, an Unscheduled lane; blocked and overdue
  tasks marked; the board's filters, day / week / month zoom, a bar opens the task sheet, dragging a platform
  task's bar moves its dates while synchronized bars are locked with the reason, live over SSE. The schedule API
  takes the board's filters and returns `is_blocked` and `version` (FR-5.13, D-006) [T-078].
- **Developer view:** assigned tasks with pull requests and delivery state, technical context, architecture
  documents, recent development activity, related requirements and technical decisions from the same context
  routes as MCP, and _Connect Claude Code_, which creates an API token and shows it with the MCP config once
  (FR-6.1) [T-076].
- **Requirements:** the project's _Requirements_ list and screens: codes `REQ-<n>` by default, acceptance
  criteria, priority, status and approval of the latest version. Every edit makes the next version, a draft; an
  approved version never changes. Owners, admins and managers approve or reject the latest version with a comment,
  recorded as an approval and in the audit log (`requirement.approved`, `requirement.rejected`); a history page
  compares any two versions field by field. Tasks are linked from the requirement and listed on the task, and the
  context engine and MCP report the link (`related_by: link`). REST contract 1.23, MCP tools contract 1.3
  (FR-2.3, FR-5.6, FR-5.7, FR-5.11, AC-11, AC-12; OQ-152 – OQ-155) [T-080].
- **Designer view:** the project's _Design_ screen and design references: a title and a link to the design (Figma or
  any URL) for a requirement and/or task. Owners, admins, managers and designers publish and edit them and ask for a
  review; owners, admins, managers and designers approve or request changes once per review, recorded as an
  approval and in the audit log (`design_reference.approved`, `design_reference.rejected`); a new link withdraws the
  review. Each reference shows implementation progress over its task and its requirement's tasks, and is flagged
  as an outstanding design dependency when work started before approval; design feedback is a comment thread; a
  requirement lists its designs with their author. REST contract 1.24 (FR-6.3, AC-21; OQ-156 – OQ-161) [T-083].
- **QA view:** the project's _QA_ screen: tasks ready for testing (in review, or with a merged pull request, until
  their latest result passes) with the acceptance criteria of their requirements' approved version and their pull
  requests, regressions (a failure after an earlier pass) and every test result. Owners, admins, managers and QA
  record results against a task and/or requirement, with tester and time; a completed result is final, and a
  retest is a new one. Filing a bug from a failed result creates a task of type `bug` linked to the result and
  its requirements, once. Tasks, bugs and requirements list their QA results. REST contract 1.25 (FR-2.8, FR-6.4,
  AC-22; OQ-013, OQ-162 – OQ-165) [T-084].
- **Client portal:** a project manager shares a project with another organization (Settings → Sharing) and picks
  what it sees: tasks, shared documents, milestones. That organization's members read it under _Shared with us_ in
  their own organization, never internal activity, comments or private documents; changing or revoking a share
  takes effect on their next request, SSE included. Audited. REST contract 1.26 (FR-10.3, FR-10.4, FR-6.5,
  BR-014, BR-015, AC-23, AC-27, AC-28; OQ-166 – OQ-169) [T-082].
- **Notifications:** a bell in the header and a _Notifications_ page: assigned to you, your task done, a task
  blocked, a pull request merged, a QA failure, a requirement or milestone changed, an approval waiting for you,
  made every minute from what changed, only for what you can read and never for your own changes. Each kind can be
  turned off and a project muted. REST contract 1.27 (FR-12.1, FR-12.2; OQ-150, OQ-170 – OQ-172) [T-086].
- **GitLab:** GitLab.com and self-managed repositories, registered with a provider choice; push, merge request and
  release webhooks at `/api/webhooks/gitlab` give the same events, task links and delivery state as GitHub's, and
  the worker syncs their files over the GitLab API (`docs/integrations/gitlab.md`; FR-4.10, OQ-173) [T-095].
- **GitHub Issues as a task source:** `tasks.source: github_issues` in `.project-sync.yaml` syncs a repository's
  issues as tasks (`#n`), status from labels or closed state, bug and priority labels; an `issues` webhook
  triggers a sync, a deleted issue cancels its task (FR-13.1, OQ-174) [T-096].
- **Notion as a documentation source:** a project manager adds Notion pages and databases with an integration
  token (`POST /api/projects/:projectId/documentation-sources`); every 15 minutes their pages become documents in
  Markdown with a category and the page as source, owned by Notion, a change being the next version. The token is
  stored encrypted and never answered. REST contract 1.28 (`docs/integrations/notion.md`; FR-11.7, FR-11.1,
  OQ-151, OQ-175) [T-097].
- **Change requests and approvals:** a change request against an approved requirement carries a reason, its
  impact and the proposed content; submitted, it is approved or rejected by an owner, admin or manager, and
  approving makes the requirement's next version, approved, with every version before kept. Managers ask for an
  approval inside the organization or of the client; a client whose share has _Approvals_ decides those in the
  portal and raises change requests there, audited in the project's organization. MCP `create_change_request`
  now stores a draft change request. REST contract 1.29, MCP tools contract 1.4 (FR-5.8, FR-5.9, FR-2.9, BR-011,
  AC-24; OQ-176 – OQ-178) [T-081].
- **Structured reports:** every project that is not archived gets a daily development summary, milestone,
  requirement change, outstanding approval and QA status report each morning at 08:00, and a weekly project
  summary on Monday, in the organization's time zone (`settings.time_zone`, default UTC). The worker also keeps
  generated documents up to date: project overview, repository overview, current development state, release notes
  and technical summary. All are `generated` documents built from the platform's records, with no LLM call
  (FR-12.3, FR-12.4, FR-11.6; OQ-029, OQ-179 – OQ-182) [T-087].
- **Delivery risks on the PM overview:** each risk flag names its rule, the item and what the rule looked at
  (dates, days blocked, threshold), judged on the organization's calendar date; the overview also lists outstanding
  approvals and requirement changes (submitted, or decided in the last 30 days). `GET /api/projects/:projectId/risks`,
  REST contract 1.34 (FR-6.2, FR-6.7; OQ-097, OQ-191, OQ-193) [T-088].
- **Management view:** `/:orgSlug/management` shows every project's health (on track, at risk, off track, from its
  risk flags), late milestones, client approvals pending, change requests, latest daily and weekly reports, and open
  tasks per assignee per project. Owners and admins see all projects, other members their own.
  `GET /api/organizations/:orgId/management`, REST contract 1.35 (FR-6.6; D-011, OQ-190 – OQ-193) [T-088].
- **Risk thresholds in project settings:** project managers set how many days a task may stay blocked and an
  approval may wait before they count as a delivery risk, each shown with its default (3 and 5 days); the PM overview
  and the management view judge by the saved values. `PATCH /api/projects/:projectId` takes `settings.risk_thresholds`
  (whole days 1–365, `null` for the default) with `If-Match`, audited; REST contract 1.36 (FR-6.2; OQ-098, OQ-191)
  [T-129].
- **Reports across projects:** `/:orgSlug/reports` lists the daily, weekly, milestone, requirement change,
  outstanding approval and QA status reports of every project the caller can see, newest period first, filtered by
  project, report type and period; each opens its document. Owners and admins see all projects, other members their
  own, and only reports they may read. `GET /api/organizations/:orgId/reports` replaces the `/api/reports/*`
  placeholder; REST contract 1.37 (FR-12.5, AC-25; OQ-194 – OQ-197) [T-094].
- **Report time zone:** owners and admins pick the organization's report time zone in general settings;
  `PATCH /api/organizations/:orgId` takes `settings.time_zone` (an IANA name, `null` for UTC) with `If-Match` and
  refuses an unknown name with `400 validation_failed`; REST contract 1.30 (FR-12.3, OQ-180, OQ-183) [T-126].
- **Traceability chain:** each requirement's _Traceability_ page shows its chain, design specification → tasks →
  branch / pull request → merged → QA result → client acceptance, every step done, in progress, failed or a gap,
  with each linked task's own delivery and QA; a missing link is shown as a gap, never hidden. Document writers
  link specification documents to a requirement there. REST contract 1.31 (FR-5.10; OQ-184 – OQ-187) [T-085].
- **Linear and Jira task sources:** a repository whose `.project-sync.yaml` says `tasks.source: linear` (with
  `tasks.linear.team`) or `jira` (with `tasks.jira.project`) takes its tasks from that Linear team or Jira project,
  read on every sync, with status names mapped by `tasks.mapping.status` or else by Linear's state type or Jira's
  status category, the name kept; an issue gone from the tracker is cancelled, and `Fixes ENG-12` links Git
  activity to it. Owners, admins and managers set the project's credentials through
  `/api/projects/:projectId/task-trackers/:provider` (Linear API key; Jira site, email and API token), stored
  encrypted and never answered. REST contract 1.32, adapter contract 1.3 (`docs/integrations/linear-jira.md`;
  FR-13.1, OQ-188) [T-124].
- **Documentation sources screen:** project settings has a _Documentation_ tab where owners, admins and managers
  list the project's Notion sources with their status, last read and last error, add one (name, a write-only
  token, pages and databases as links or ids, categories per parent id) and remove one, its documents kept
  (FR-11.7, OQ-175) [T-125].
- **Task trackers screen:** project settings has a _Task trackers_ tab where owners, admins and managers see whether
  the project's Linear and Jira credentials are set, with Jira's site and email and when they changed, set or
  replace them (tokens write-only) and remove them, after a confirm saying the tasks already read stay
  (FR-13.1, OQ-188) [T-127].
- **Linear and Jira webhooks:** `POST /api/webhooks/linear/:projectId` and `/api/webhooks/jira/:projectId` verify
  each delivery with the tracker's signing secret (HMAC of the body; Linear's within a minute) and queue an
  incremental sync of every repository reading that tracker, once per delivery, so a change arrives within a minute;
  an unsigned or wrongly signed one is refused. Managers paste the secret in the screen's _Webhook_ dialog or through
  `PUT /api/projects/:projectId/task-trackers/:provider/webhook`, stored encrypted and never answered. REST contract
  1.33 (`docs/integrations/linear-jira.md`; FR-13.1, FR-3.16, OQ-189) [T-128].

### Changed

- **Service images:** each runs the Node binary alone on Alpine as user `node` (no npm, corepack or yarn), and
  the API image no longer carries Next.js, React and test tooling through better-auth's optional peers
  (716 MB → 176 MB); CI builds every image and waits for its healthcheck (NFR-12) [T-110].
- **Release:** `node tools/bump-version.mjs X.Y.Z` sets the version in every manifest (`--check` finds one left
  behind); the release workflow refuses a tag that differs from the manifests [T-115].
- Repository names in lists, activity and context are the part after the last `/`, for GitLab's nested groups
  [T-095].
- A requirement with an approved version no longer takes content edits (`409 change_request_required`): it
  changes through an approved change request (BR-011, OQ-176) [T-081].

### Fixed

- `/health` answers 503 with the dependency `down` when its check throws or hangs (1.5 s), instead of 500 [T-112].
- An edit of a closed GitHub pull request no longer reads as a reopening: `pull_request.edited` of a closed pull
  request is not consumed (github-integration.md 1.1) [T-042].

### Deployment

- First deployment: follow `docs/DEPLOYMENT.md` from step 0.
- Apps now connect as `pip_app`; set `APP_DB_PASSWORD` and run migrations before starting them. Local:
  `make dev-env` adds the new keys to an existing `infra/.env` [T-020].
- Migrations are forward-only: roll back by restoring the pre-deploy backup (D-007) [T-020].
- New optional `AUTH_RATE_LIMIT_MAX` (auth requests per client address and route per minute): leave it empty in
  production (10, OQ-058). `make dev-env` sets 1000 in `infra/.env`, so the dev stack's browser tests do not hit
  the limit; run it once to add the key to an existing file [T-123].
- New migration `0001_tenancy`: run `make db-migrate` before starting the apps [T-021].
- New migration `0002_tasks`: run `make db-migrate` before starting the apps [T-022].
- New migration `0004_documents`: run `make db-migrate` before starting the apps [T-023].
- New migration `0006_auth`: run `make db-migrate` before starting the apps [T-030].
- New migration `0011_collaboration`: run `make db-migrate` before starting the apps [T-026].
- New migration `0012_document_deletion`: run `make db-migrate` before starting the apps [T-035].
- New migration `0013_planning`: run `make db-migrate` before starting the apps [T-117].
- New migration `0014_git`: run `make db-migrate` before starting the apps [T-025].
- New migration `0017_sync_runs` (sync runs, `source_removed_at`, repository scope lookup): applied by the
  `migrate` service, or `make db-migrate` locally, before starting the apps [T-054].
- New migration `0018_retention` (functions only): run `make db-migrate` before starting the worker. Optional
  `RETENTION_PAYLOAD_DAYS`, `RETENTION_AUDIT_DAYS`, `RETENTION_SYNC_RUN_DAYS`, `RETENTION_DRY_RUN` in `.env`;
  consider one run with `RETENTION_DRY_RUN=true` first [T-056].
- New migration `0015_event_processing`: run `make db-migrate` before starting the apps [T-051].
- New migration `0022_sync_recovery` (one index on `project_events`): applied by the `migrate` service, or
  `make db-migrate` locally, before starting the worker [T-055].
- New migration `0023_release_commits`: applied by the `migrate` service, or `make db-migrate` locally, before
  starting the apps. Existing integrations get their task id pattern at their next sync; links appear for activity
  stored from then on and for tasks created after it [T-043, T-044].
- New migration `0024_agent_marks` (columns, a lookup function, a backfill of `task_versions.via`): applied by the
  `migrate` service, or `make db-migrate` locally, before starting the apps and the MCP server. Agents that write
  need a token with the `write` scope [T-064].
- New migration `0025_context_cache` (two tables, trigger functions and statement triggers on 36 tables): applied by
  the `migrate` service, or `make db-migrate` locally, before starting the apps [T-061].
- The MCP image now carries the API's context engine and `@modelcontextprotocol/sdk`; `/mcp` answers MCP
  requests instead of `501` [T-063].
- New migration `0026_implementation_summaries` (one table; clears the `unsupported_event_type` results of
  `implementation.summary` events so sync recovery replays those of the last 7 days): applied by the `migrate`
  service, or `make db-migrate` locally, before starting the apps, the worker and the MCP server [T-065].
- New migration `0027_requirement_task_links` (one table, a lookup function, context-cache triggers): applied by
  the `migrate` service, or `make db-migrate` locally, before starting the apps and the MCP server [T-080].
- New migration `0028_design_reference_feedback` (one table, a `version` column on `design_references`, a lookup
  function): applied by the `migrate` service, or `make db-migrate` locally, before starting the apps [T-083].
- New migration `0029_qa_result_bugs` (`bug_task_id` and `version` columns on `qa_results`, a lookup function):
  applied by the `migrate` service, or `make db-migrate` locally, before starting the apps [T-084].
- New migrations `0030_client_portal` (a table, share-scoped read policies, lookup functions),
  `0031_notifications` (three tables), `0032_gitlab_provider` (a lookup function, `gitlab` allowed as provider)
  and `0033_documentation_sources` (one table): applied by the `migrate` service, or `make db-migrate` locally,
  before starting the apps, the worker and the MCP server [T-082, T-086, T-095, T-097].
- New migration `0034_change_requests` (columns on `change_requests` and `requirement_versions`, share write
  policies, a trigger, lookup functions): applied by the `migrate` service, or `make db-migrate` locally, before
  starting the apps and the MCP server [T-081].
- New migration `0035_task_trackers` (one table): applied by the `migrate` service, or `make db-migrate` locally,
  before starting the apps and the worker. Linear and Jira sources are read only by a worker with
  `SECRETS_ENCRYPTION_KEY` set, the same key as the API's; `make db-rotate-secrets` re-encrypts their tokens too
  [T-124].
- New migration `0036_task_tracker_webhooks` (three columns on `task_trackers`, one lookup function): applied by the
  `migrate` service, or `make db-migrate` locally, before starting the API. The tracker webhooks are served only
  when the API has `SECRETS_ENCRYPTION_KEY`; `make db-rotate-secrets` re-encrypts their secrets too [T-128].
- GitLab: set `GITLAB_WEBHOOK_SECRET` for the API (`/api/webhooks/gitlab` is served only with it) and
  `GITLAB_TOKEN` (and `GITLAB_API_URL` for self-managed) for the worker (`docs/integrations/gitlab.md`) [T-095].
- GitHub App: subscribe to the **Issues** event for issue-sourced tasks [T-096].
- Notion sources need `SECRETS_ENCRYPTION_KEY` on the API and the worker: without it adding a source is `503` and
  the documentation job does not run. A set key that is not 64 hex characters now stops both at start [T-097].
- New migrations `0019_repository_removal`, `0020_github_webhooks` (lookup function only) and
  `0021_incremental_sync`: applied by the `migrate` service, or `make db-migrate` locally, before starting the
  apps [T-122, T-040, T-053].
- GitHub App: set `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` and `GITHUB_WEBHOOK_SECRET` for the API and the
  worker; `/api/webhooks/github` is served only with the secret. Leave `GITHUB_API_URL` empty in production
  (`docs/integrations/github.md`) [T-040].
- The stacks now run migrations themselves: a one-shot `migrate` service (API image, `node dist/migrate.js`) runs
  before `api` and `worker`; `make db-migrate` remains for host runs. Set `APP_DB_PASSWORD` and `PUBLIC_URL` in the
  production `.env` (DEPLOYMENT.md §3) [T-111].
- The API now needs `PUBLIC_URL` (the origin users reach, e.g. `https://pip.example.com`) and a `SESSION_SECRET`
  of at least 32 characters; GitHub sign-in needs `GITHUB_OAUTH_CLIENT_ID` / `GITHUB_OAUTH_CLIENT_SECRET` with
  callback `$PUBLIC_URL/api/auth/callback/github`. Local: `make dev-env` adds `PUBLIC_URL` [T-030].
- New migration `0007_invitations`: run `make db-migrate` before starting the apps [T-119].
- Invitation and password-reset e-mails need `SMTP_URL` and `MAIL_FROM` (`MAIL_FROM` required when `SMTP_URL`
  is set). Without `SMTP_URL` nothing is sent; admins copy invitation links from the API response [T-119].
- New migration `0008_organization_version`: run `make db-migrate` before starting the apps [T-031].
- New migration `0009_project_version`: run `make db-migrate` before starting the apps [T-032].

[Unreleased]: https://github.com/ramadhan-zain/project-intelligence-platform/commits/main
