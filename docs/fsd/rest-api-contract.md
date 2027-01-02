# REST API contract

**Version:** 1.37 (2027-01-02) — grows by minor versions as tasks add routes; a breaking change needs a major
version.
**Changelog:** 0.1 initial route list from source §10.2 (FR-8.4). 1.0 base conventions frozen: error envelope
and codes, lists, filters, sort, versioning, auth, typed client (T-012, input: `docs/design/screens.md` §6).
1.1 auth routes, session cookie name, error codes `invalid_credentials`, `email_taken`, `rate_limited` (T-030).
1.2 invitation routes (R-02), password reset, sign-up with `invitation_token`, error codes `email_mismatch`,
`already_member`, `invitation_exists`, `invitation_unavailable`, first timestamps (ISO 8601) (T-119).
1.3 organization settings and member routes (R-03, R-04), first `If-Match` route, first paged list with `total`,
error codes `slug_taken`, `last_owner`, `member_in_use` (T-031, OQ-067–OQ-069).
1.4 project and project member routes (R-05–R-07), `organization_id` on the project list and create,
`already_member` also for project members (T-032, OQ-070–OQ-074).
1.5 repository list and registration, error code `already_registered` (T-033, OQ-075–OQ-077).
1.6 `POST /api/organizations` creates another organization owned by the caller (T-120, OQ-078).
1.7 organization audit log `GET /api/organizations/:orgId/audit-log` (T-039, OQ-079, OQ-080).
1.8 SSE stream `GET /api/events/stream` as a contract route with `stream: true`, `change` values, per-message
permission check and revocation (T-038, OQ-081–OQ-085).
1.9 task routes: list, counts, create, read, `PATCH` with source ownership, history, comments, dependencies; error codes
`dependency_exists`, `dependency_cycle` (T-034, OQ-091–OQ-095).
1.10 activity timeline with keyset cursor (T-036, OQ-099, OQ-100).
1.11 document routes (R-22–R-24): list, create, read, `PATCH` of native documents, `DELETE` (soft, audited),
versions, one version, line diff, restore as a new version (audited); `can_restore` on the document (T-035).
1.12 milestones (R-19), schedule with derived bar starts and dependency edges (R-20), progress with rule, inputs,
tiles, blocked list and trend (R-21); `progress` filled and `settings.progress_rule` on projects (T-117, OQ-107, OQ-108).
1.13 event intake `POST /api/integrations/events` live: integration token, event contract error codes, not in
`openapi.json` (T-037, OQ-116).
1.14 sync conflict review: list a project's conflicts (keyset cursor, `resolved`) and resolve one (audited) (T-121, OQ-124).
1.15 repository full resync request (audited) and integration health with adapter version, latest runs and
diagnostics; error codes `no_integration`, `integration_paused`, `unavailable` (T-054, OQ-130–OQ-134).
1.16 personal API tokens: list, create (plaintext once), revoke; a token authenticates every `member` route in its
organization and scopes, account routes need a session (T-062, OQ-137).
1.17 repository edit (`PATCH`, default branch, `If-Match`) and soft removal (`DELETE`), both audited; `version` on
the repository (T-122, OQ-077).
1.18 a task's Git links with their source and its delivery state; manual link and unlink (T-043, T-044, OQ-145).
1.19 agent-generated marks: `agent { changed_at, accepted_at, accepted_by }` on tasks, comments and documents,
version actor type `agent`; a task or comment write with an API token is an agent's; accept routes for a task, a
comment and a document, audited, refused to tokens (T-064, R-17, OQ-050, OQ-146).
1.20 context routes: one GET per MCP read tool under `/api/projects/:projectId/context`, same payload as the
tool; error `ambiguous` (409) (T-066, FR-8.4, OQ-148).
1.21 implementation summaries: list and submit under `/api/tasks/:taskId/implementation-summaries`; the same
summary again answers the stored one (`200`) (T-065, FR-8.7, OQ-149).
1.22 `agent=true` on the task list and counts: tasks whose last agent change is not yet accepted (T-123, BR-012);
the schedule takes the board's other filters (`q`, `priority`, `type`, `label`, `blocked`, `agent`) and returns
`is_blocked` and `version` per task, for a dragged bar's `If-Match` (T-078).
1.23 requirements: list, create, read, `PATCH` (a content change is the next draft version, or a status), versions,
diff, a decision on the latest version, task links from both sides; error codes `code_taken`, `already_decided`,
`version_superseded`, `not_approved`; `requirement.read` in a project's `permissions`; `related_by` / `link_source`
`link` in the context answers (T-080, OQ-152 – OQ-155).
1.26 project shares (list, create by organization slug, change permissions, revoke; audited), the organization's
shared projects and the client portal routes (`/api/portal/projects/:projectId`, its shared documents); error code
`already_shared`; the SSE stream opens for share members and sends them task, shared document and milestone changes
only (T-082, OQ-166 – OQ-169).
1.27 notifications: the caller's own in an organization (`GET /api/notifications`, with the unread count), marking
them read (`POST /api/notifications/read`), and the caller's settings (`GET`/`PUT /api/notification-settings`:
kinds turned off, projects muted) (T-086, FR-12.1, FR-12.2, OQ-150, OQ-170 – OQ-172).
1.28 external documentation sources of a project: list, add (Notion, with its token, stored encrypted and never
answered; `503 unavailable` without the encryption key), remove; audited (T-097, FR-11.7, OQ-175).
1.29 change requests (list, raise, edit, submit, withdraw, decide; approving makes the requirement's next version)
and approvals (list, ask for one internal or of a client, withdraw); a requirement with an approved version answers
`409 change_request_required` to a content edit and shows `change_request_required`, `can_propose_change`,
`can_request_approval`; portal routes for a client with `approval`: approved requirements, an approval with what it
is about, its decision, a change request; the portal's pending approvals name their requirement version or
milestone; error codes `change_request_required`, `not_open`, `not_submitted`, `nothing_proposed`,
`already_requested` (T-081, OQ-176 – OQ-178).
1.30 `PATCH /api/organizations/:orgId` also takes `settings.time_zone`: an IANA name the runtime knows, merged into
`settings` (other keys kept), `null` removes it (UTC); an unknown name or settings key → `400 validation_failed`
(T-126, OQ-180, OQ-183).
1.31 a requirement's traceability chain `GET /api/requirements/:requirementId/trace` (steps `done`, `in_progress`,
`failed`, `gap`) and its specification links `PUT`/`DELETE …/specifications/:documentId` (T-085, OQ-184 – OQ-187).
1.32 a project's Linear and Jira credentials `GET /api/projects/:projectId/task-trackers`, `PUT`/`DELETE
…/task-trackers/:provider` (`linear` takes `token`; `jira` takes `site`, `email`, `token`); the token is never
answered (T-124, OQ-188).
1.33 a task tracker's webhook signing secret `PUT`/`DELETE /api/projects/:projectId/task-trackers/:provider/webhook`
(`secret`, 16–500 characters, never answered; trackers answer `webhook_secret_set_at`); Linear and Jira webhooks
`POST /api/webhooks/linear/:projectId`, `POST /api/webhooks/jira/:projectId` (T-128, OQ-189).
1.34 a project's delivery risks `GET /api/projects/:projectId/risks`: flags with rule, item, inputs and related
tasks, every rule checked with its count, thresholds and the organization's calendar date (T-088, OQ-014, OQ-097,
OQ-098, OQ-191).
1.35 the management view `GET /api/organizations/:orgId/management` (R-27): projects with health, risk counts, late
milestones, client approvals, change requests, latest reports; late milestones; open tasks per assignee per project
(T-088, OQ-190 – OQ-193, D-011).
1.36 `PATCH /api/projects/:projectId` takes `settings.risk_thresholds` (`blocked_days`, `approval_pending_days`, whole
days 1–365, `null` returns the default); `ProjectDetail.settings` carries the stored overrides (T-129, OQ-098, OQ-191).
1.37 reports across projects `GET /api/organizations/:orgId/reports` (R-28), replacing the `/api/reports/*`
placeholder: the FR-12.3 reports of the projects the caller sees, filtered by project, type and period (T-094,
OQ-194 – OQ-197).
**Schema source:** route definitions in `packages/contracts/src/api/` (`ROUTES`), each defined once: `apps/api`
registers and validates it, `apps/api/src/openapi.ts` documents it, the typed client
(`packages/contracts/src/client.ts`) derives its types from it. Snapshot `apps/api/openapi.json` (OpenAPI 3.1)
is checked by `tests/contract/openapi.test.ts`; after an intended change run `make schemas` and commit the diff.

## Conventions

**Base path** `/api` (except `/health`). JSON in and out, `snake_case` fields.

**Auth.** Session cookie `pip_session` (web, OQ-002, OQ-058; `__Secure-pip_session` in production) or
`Authorization: Bearer <API token>` (agents, OQ-020): looked up on every request; the token's organization is the
only one it sees (any other answers `404`), a `read` token gets `403 forbidden` on anything but `GET`, and account
routes (`/api/auth/*`, `/api/invitations/*`, `/api/tokens*`, `POST /api/organizations`) answer `403` (OQ-137). A task
change or comment written with a token is an agent's: agent-generated until a person accepts it (OQ-050, OQ-146).
Routes are `none` (public) or `member`; a `member` route
without a valid session answers `401 unauthorized`. Auth routes are contract routes like every other (OQ-057),
rate-limited per client address.

**Errors.** Every non-2xx body is `ApiError`: `{ error, message, issues?, current? }`.

| `error` | HTTP | When |
|---|---|---|
| `bad_request` | 400 (or the 4xx Fastify raised) | malformed request: invalid JSON, wrong content type |
| `validation_failed` | 400 | params, query or body fail the route schema; `issues: [{ field, message }]`, `field` like `body.title` |
| `unauthorized` | 401 | no or invalid session / token |
| `invalid_credentials` | 401 | sign-in with a wrong e-mail or password (never says which) |
| `forbidden` | 403 | caller may read the resource but not do this |
| `email_mismatch` | 403 | accepting an invitation while signed in with another e-mail than the invited one (OQ-064) |
| `not_found` | 404 | unknown route, or a resource the caller may not read (never 403: no leak) |
| `version_conflict` | 409 | `If-Match` is stale; `current` carries the current record |
| `email_taken` | 409 | sign-up with an e-mail that already has an account |
| `already_member` | 409 | inviting an e-mail that already belongs to a member of the organization (OQ-063), or adding a project member twice (OQ-072) |
| `invitation_exists` | 409 | inviting an e-mail that has a pending invitation; resend it instead (OQ-063) |
| `already_registered` | 409 | registering a repository the organization has registered already, to any of its projects (OQ-075) |
| `slug_taken` | 409 | changing an organization's slug to one another organization uses (OQ-069) |
| `last_owner` | 409 | demoting, suspending or removing the organization's last active owner (OQ-067) |
| `member_in_use` | 409 | removing a member still referenced as task assignee, project manager or API token holder; suspend instead (OQ-068) |
| `dependency_exists` | 409 | adding a task dependency that exists already (OQ-092) |
| `dependency_cycle` | 409 | adding a task dependency that would close a cycle; the message names the path of task ids (OQ-092) |
| `no_integration` | 409 | starting a sync of a repository that has no integration yet (OQ-130) |
| `integration_paused` | 409 | starting a sync of a repository whose every integration is paused (OQ-130) |
| `code_taken` | 409 | creating a requirement with a code another requirement of the project has (OQ-155) |
| `already_decided` | 409 | deciding on a requirement version that was approved or rejected already (OQ-154) |
| `version_superseded` | 409 | deciding on a requirement version that is not the latest one (OQ-154) |
| `not_approved` | 409 | setting a requirement `implemented` or `verified` while its latest version is not approved (OQ-155) |
| `not_in_review` | 409 | approving or rejecting a design reference nobody asked to review (OQ-157) |
| `already_completed` | 409 | editing a QA result that is completed; retest by recording a new one (OQ-163) |
| `not_failed` | 409 | filing a bug from a QA result that did not fail (OQ-163) |
| `bug_filed` | 409 | filing a second bug from the same failed QA result (OQ-163) |
| `ambiguous` | 409 | a context document asked for by a path several repositories of the project hold; pass `repository_id` (OQ-148) |
| `invitation_unavailable` | 410 | invitation link expired, revoked, declined or already accepted; the message names the state (OQ-064) |
| `source_owned` | 422 | write to a source-owned field (FR-8.3); `issues: [{ field, owner, source_path }]` |
| `rate_limited` | 429 | too many auth requests from one client; `Retry-After` gives the seconds to wait |
| `internal` | 500 | anything else; the message is always "Internal server error" (no leak) |
| `unavailable` | 503 | a dependency (the job queue) is down; nothing was changed, retry later |

**Lists.** `?cursor=&limit=` — `limit` default 50, max 100; the cursor is opaque. Response
`{ items, next_cursor, total? }`: `next_cursor` is `null` on the last page; `total` only where a screen shows a
count. Kanban columns load per status (OQ-047).

**Filters and sort.** Filters are repeated query parameters (`?status=todo&status=blocked`), parsed to an
array even when given once. Sort: `?sort=field` ascending, `?sort=-field` descending, from a per-route list.

**Versioning.** Every mutable resource returns `version`. `PATCH` takes `If-Match: <version>` and answers
`409 version_conflict` with the current record. `If-Match` takes the bare or quoted number (`3`, `"3"`); a
missing or malformed one answers `400 validation_failed` with the issue on `headers.if-match`.

**Read responses.** Tasks and documents carry `editable_fields: string[]` computed from source ownership and
the caller's permission, so clients never re-implement the rules. Where a screen shows a name, embed a summary
instead of a bare id: `assignee { id, name, image }`, `repository { id, name }`, `milestone { id, name }`,
`actor { type, id, name }`.

**Typed client.** `createClient({ baseUrl, token?, fetch? }).call(route, { params, query, body }, { ifMatch })`
returns the route's response type; any other status throws `ApiClientError { status, body: ApiError }`.

## Routes

| Method | Path | Purpose | Release |
|---|---|---|---|
| GET | `/health` (no `/api` prefix) | dependency status, `X-Release-Version` header | R1 |
| POST | `/api/auth/sign-up` | account + organization + owner membership, or with `invitation_token` account + membership in the inviting organization; signs in (OQ-055) | R1 |
| POST | `/api/auth/sign-in`, `/api/auth/sign-in/github` | password sign-in; GitHub sign-in / sign-up returns the authorize URL (OQ-059) | R1 |
| GET | `/api/auth/callback/github` | OAuth callback, served by the auth library; answers with redirects, not JSON | R1 |
| POST | `/api/auth/sign-out` | deletes the session, clears the cookie | R1 |
| GET | `/api/auth/session` | signed-in user and memberships (R-01) | R1 |
| POST | `/api/auth/password/forgot`, `/api/auth/password/reset` | e-mail a one-use reset link (always 204); set a new password, signs out every session (OQ-060, OQ-065, OQ-066) | R1 |
| GET/POST/DELETE | `/api/organizations/:orgId/invitations`, `…/:invitationId/resend`, `…/:invitationId` | invite (link returned once), list, resend, revoke; owner and admin only (R-02, OQ-061–OQ-063) | R1 |
| GET/POST | `/api/invitations/:token`, `…/accept`, `…/decline` | what a link offers; accept (signed in, invited e-mail) or decline (R-02, OQ-064) | R1 |
| GET/PATCH | `/api/organizations/:orgId` | settings; any active member reads, owner and admin change name, slug and `settings.time_zone` (report time zone, IANA, `null` = UTC) with `If-Match` (R-03, OQ-069, OQ-183) | R1 |
| GET/PATCH/DELETE | `/api/organizations/:orgId/members`, `…/:memberId` | members (`q`, `role`, `status`, sort `name`, `role`, `joined_at`, `total`); owner and admin change role, suspend, reactivate, remove; audited (R-04, OQ-067, OQ-068) | R1 |
| POST | `/api/organizations` | create another organization; any signed-in user, who becomes its owner; `slug` optional (derived from the name), a taken one → `409 slug_taken`; audited (OQ-055, OQ-078) | R1 |
| GET | `/api/organizations/:orgId/management` | management view (T-088, S-14, R-27, FR-6.6): owners and admins see every project, other members the projects they are a member of (OQ-190), archived left out, at most 200 (`truncated`); per project `health` (`on_track` · `at_risk` · `off_track` from the risk flags, OQ-192), `risk_counts` per rule, `thresholds`, `late_milestones`, `client_approvals { pending, oldest_requested_at }`, `change_requests { waiting, decided_recently }` (30 days, OQ-193), `reports { daily, weekly }` (latest daily development summary and weekly project summary), `progress` as the project list; `late_milestones` oldest target first (≤ 50); `allocation` open tasks per assignee per project, no unassigned row (D-011); `health`, `mine=true`, sort `health` (worst first, default), `name`, `target_date`; `today`, `time_zone` of the organization | R4 |
| GET | `/api/organizations/:orgId/reports` | reports across projects (T-094, S-15, R-28, FR-12.5): the FR-12.3 reports (generator `pip-reports`; the FR-11.6 living documents are not listed) of the projects the caller sees as the management view does (owners and admins every project, other members the projects they are a member of, archived left out, at most 200: `truncated`; OQ-194), each only if the caller may read it as a document; `project` and `type` (repeated), `from`, `to` (calendar dates: the period overlaps them); newest period first, then project name, then type in FR-12.3 order (OQ-196); `items [{ id, title, report_type, period_start, period_end, time_zone, project { id, name }, updated_at }]`, `next_cursor`, `total`, `projects [{ id, name }]` | R5 |
| GET | `/api/organizations/:orgId/audit-log` | audit log (FR-10.5), newest first: `action` (repeated, from `AUDIT_ACTIONS`), `actor_id`, `project_id`, `target_type`, `target_id`, `from` / `to` (inclusive); entry = action, actor `{ type, id, name }`, project, target, `before` / `after`, `created_at`; owner and admin only, read-only (OQ-079, OQ-080) | R1 |
| GET/POST/PATCH | `/api/projects`, `/api/projects/:projectId` | projects (R-05, R-06): list (`organization_id`, `q`, `status`, `mine`, sort `last_activity_at`, `name`, `target_date`, `total`) and create (owner, admin) take the organization; read with the caller's `permissions`; change with `If-Match` (owner, admin, manager); audited (OQ-070, OQ-071, OQ-074); `settings.progress_rule` (OQ-108) and `settings.risk_thresholds` (`blocked_days`, `approval_pending_days`: whole days 1–365, `null` for one or all returns the default; read back as the valid stored overrides; T-129, OQ-098, OQ-191) | R1 |
| GET/POST/PATCH/DELETE | `/api/projects/:projectId/members`, `…/:memberId` | project members (R-07, `q`, `role`): anyone who reads the project lists; owner, admin and manager add, re-role, remove; audited (OQ-072, OQ-073) | R1 |
| GET/POST | `/api/projects/:projectId/repositories` | repositories (S-07): anyone who reads the project lists, by `external_id`; owner, admin and manager register (`provider`, `external_id` `owner/name`, optional `url`, `default_branch` default `main`); `integration_status`, `last_synced_at` read-only; one repository once per organization (`409 already_registered`); audited (OQ-075–OQ-077) | R1 |
| PATCH/DELETE | `/api/projects/:projectId/repositories/:repositoryId` | owner, admin and manager change the default branch (`If-Match`, `409 version_conflict` with `current`) or remove the repository: it stops synchronizing (integrations paused, integration tokens revoked) and leaves the list; its synchronized records stay as history; registering it again to the project brings it back; both audited (T-122, OQ-077) | R1 |
| GET/POST/PATCH | `/api/projects/:projectId/tasks`, `/api/tasks/:taskId` | tasks (S-08, S-09, R-10, R-12, R-13): list (`q`, `status`, `priority`, `type`, `label`, `assignee` = id / `me` / `none`, `source` = repository id / `platform`, `milestone_id`, `blocked`, `agent`, sort `updated_at`, `due_date`, `priority`, `title`, `status`, `total`) for anyone who reads the project; create platform-native tasks only (`task.write`, OQ-095); read with `dependencies { blocking, blocked_by }`, `field_ownership`, `lock_reason` and `editable_fields`; change with `If-Match` (`task.write`): a changed value of a field the task's source owns → `422 source_owned` (FR-8.3, OQ-094); `start_date` after `due_date` refused on platform-native tasks (OQ-035); assignee must be an active member who reads the project (OQ-093) | R1 |
| GET | `/api/projects/:projectId/tasks/counts?group_by=status\|assignee\|repository\|milestone` | `{ items: [{ key, label, count }] }` with the list's filters; `none` / `platform` for no value (R-11) | R1 |
| GET | `/api/tasks/:taskId/history` | versions newest first, each with `changes: [{ field, before, after }]` and actor (FR-5.5, R-14, OQ-091) | R1 |
| GET/POST | `/api/tasks/:taskId/comments` | comments oldest first; `comment.write` to add, on any task (OQ-091, OQ-094) | R1 |
| POST | `/api/tasks/:taskId/accept`, `/api/comments/:commentId/accept`, `/api/documents/:documentId/accept` | a person accepts an agent's work (R-17, BR-012): the task's last agent change, an agent comment, an agent document (`origin = agent`); `agent.accepted_at` / `accepted_by` set, audited `task.accepted` / `task_comment.accepted` / `document.accepted` once (accepting again, or what no agent wrote, returns it unchanged); `task.write` (comments: on their task), `document.write`; an API token → `403` (OQ-050, OQ-146) | R3 |
| POST/DELETE | `/api/tasks/:taskId/dependencies`, `…/:blockingTaskId` | another task of the project blocks this one (`blocking_task_id`); duplicates → `409 dependency_exists`, cycles → `409 dependency_cycle`, another project's task → `404` (`task.write`, FR-5.4, OQ-092) | R1 |
| GET/POST/DELETE | `/api/tasks/:taskId/links`, `…/links/:type/:itemId` | a task's Git activity (S-09, R-18): linked commits, pull requests and branches (`type`, `id`, `repository_id`, `source` = `manual` / `adapter` / `branch` / `description` / `message`, `ref`, `title`, `url`, `status`, `at`), newest first, and `delivery { canonical, stage, active_branches, merge_commits, released_in, completed }` derived when read (FR-4.9, BR-007, OQ-103); link by hand with `{ type, repository_id, ref }` (sha, number or branch name; an item outside the task's project → `404`); `DELETE` removes the link and keeps naming conventions from re-linking that item (`task.write`, FR-4.7, BR-017, OQ-101, OQ-145) | R2 |
| GET/POST | `/api/tasks/:taskId/implementation-summaries` | what was implemented for the task (FR-8.7, OQ-149): `summary`, `changed_files[]`, `pull_request?` (number), `commits[]` (shas); entry = those with the pull request and commits resolved (`id` null until the platform has them) and `agent_generated`; newest first. POST `task.write`; `201` new, `200` when the task already has the same summary (text, commits, pull request), whichever path stored it (REST, MCP, `implementation.summary` event); with an API token it is an agent's | R3 |
| GET/POST/PATCH/DELETE | `/api/projects/:projectId/documents`, `/api/documents/:id`, `/api/documents/:id/versions[/:version[/restore]]`, `/api/documents/:id/diff` | documents, history, diff, restore (T-035) | R1 |
| GET/POST/PATCH | `/api/projects/:projectId/milestones[/:milestoneId]` | milestones by position with `task_counts { done, total }` and `is_late` (R-19, OQ-107); `project.manage` to create and change (`If-Match`) | R1 |
| GET | `/api/projects/:projectId/schedule` | Gantt (S-13, R-20): tasks with `start`, `due`, `start_derivation` (OQ-035), `is_blocked`, `version` and dependency edges; `milestone_id` / `assignee` / `repository` / `status` filters plus the task list's `q`, `priority`, `type`, `label`, `blocked`, `agent`; pages of 100 | R1 |
| GET | `/api/projects/:projectId/progress` | PM overview (S-12, R-21): rule, value, inputs, tiles, milestones, blocked (≤ 20), 12-week trend; `?explain=1` adds counted task ids (OQ-006, OQ-107, OQ-108) | R1 |
| GET | `/api/projects/:projectId/risks` | delivery risks (T-088, FR-6.2): `flags` of `task_overdue`, `task_blocked` (time from task history: the latest blocked stretch), `milestone_overdue` (`related` = its unfinished tasks), `approval_pending`, each with `rule`, `entity { type, id, title }` and `inputs`; `rules` every rule with its `count`; `thresholds` from `settings.risk_thresholds` over the defaults (a refused value = defaults); `today` and `time_zone` of the organization (OQ-014, OQ-097, OQ-098, OQ-191); `task.read` | R4 |
| GET | `/api/projects/:projectId/activity` | timeline (S-11, R-25, FR-1.8): newest first, `repository_id`, `entity_type`, `source_type` (repeated), `from` / `to` (inclusive); keyset cursor so new events do not shift older pages; entry = event type, entity `{ type, id, external_id, title }` (id and title when the platform holds it), source, repository, actor derived from the source, summary, `sync_result` for `project.manage` only; a private document's events reach only its author; `activity.read` (OQ-099, OQ-100) | R1 |
| GET/POST | `/api/projects/:projectId/conflicts`, `/api/projects/:projectId/conflicts/:conflictId/resolve` | sync conflict review (BR-006, FR-9.9): newest first, open ones unless `resolved=true`, keyset cursor; entry = event, entity `{ type, id, external_id }`, field, reason, owner rule, `incoming` and `current` values, `resolved_at` / `resolved_by`; resolve sets both for the caller, is audited `sync_conflict.resolved` once (resolving again returns it unchanged) and never changes the stored value; `project.manage` (403 for other project members, 404 outside the project) (OQ-111, OQ-124) | R2 |
| GET | `/api/events/stream?project_id=` | SSE stream (FR-9.13), see §SSE: anyone who reads the project | R1 |
| POST | `/api/integrations/events` | event intake (event-envelope-contract.md): integration token, not a session; its errors use the event contract's codes (`validation`, `unauthenticated`, `forbidden`, `unavailable`) with `message`, not the table above (OQ-116); not in `openapi.json` | R2 |
| POST | `/api/webhooks/github` | GitHub webhooks (github-integration.md) | R2 |
| POST | `/api/webhooks/linear/:projectId`, `/api/webhooks/jira/:projectId` | Linear and Jira webhooks: HMAC-SHA256 of the raw body with the tracker's signing secret (`Linear-Signature` hex, `webhookTimestamp` within a minute; Jira `X-Hub-Signature: sha256=…`); `401` when unsigned, wrongly signed or the project has no secret; a signed issue delivery queues one incremental sync per connected repository reading that tracker, job id from `Linear-Delivery` / `X-Atlassian-Webhook-Identifier` (else the body's hash); `202` `{ delivery, result: queued \| ignored, queued }` (T-128, OQ-189) | R5 |
| POST | `/api/webhooks/gitlab` | GitLab webhooks (`X-Gitlab-Token`; push, merge request, release hooks), the same platform events as GitHub's; the first delivery for a registered GitLab repository connects it (T-095, OQ-173) | R5 |
| POST | `/api/repositories/:repositoryId/sync` | full resync (FR-3.17): body `{ kind: "full" }` (the default); `202` with one queued job per integration that is not paused (`{ integration_id, job_id }`), each audited `integration.sync_requested`; no integration → `409 no_integration`, all paused → `409 integration_paused`, queue down → `503 unavailable` (nothing audited); `project.manage` (403 for other project members, 404 outside the project) (OQ-130) | R2 |
| GET | `/api/repositories/:repositoryId/health` | integration health (FR-3.18, FR-3.19): per integration `health` (`ok`, `degraded`, `down`), `reasons`, `paused`, `adapter_version`, `sync_mode`, `status`, `last_success_at`, the 10 latest runs (kind, result, commit, adapter version, times, counts, `diagnostic_counts`, error) and the latest run's `diagnostics` and `task_sources`; `project.manage` (OQ-132–OQ-134) | R2 |
| GET/PATCH | `/api/repositories/:id/integration` | integration configuration | R2 |
| GET | `/api/projects/:projectId/context/overview`, `…/context/repositories/:repositoryId`, `…/context/tasks`, `…/context/activity`, `…/context/requirements`, `…/context/decisions`, `…/context/documents/:documentId`, `…/context/documents?path=`, `…/context/related/:entityType/:entityId` | the context engine (T-060): each route is one MCP read tool (`get_project_overview`, `get_repository_context`, `get_project_tasks`, `get_recent_activity`, `get_project_requirements`, `get_technical_decisions`, `get_document` by id or path, `get_related_entities`), its arguments as query parameters (`status` repeated, `include_*` as `true`/`false`), the same payload through the same handler and cache (T-061); an entity of another project is `404`; a section the caller's grants do not reach `403` (OQ-140, OQ-148) | R3 |
| GET/POST/DELETE | `/api/tokens`, `/api/tokens/:tokenId` | personal API tokens (FR-8.5): the caller's own in one organization (`organization_id`), newest first, revoked ones included; create (`name`, `scopes` `read` / `write`, default `read`, optional future `expires_at`) answers the plaintext once; revoke is refused from the next request on (REST, MCP, SSE); create and revoke audited; session only, any active member (OQ-137) | R3 |
| GET/POST | `/api/projects/:projectId/requirements` | requirements (T-080): list (`q` on code or title, `status`, `approval_status` repeated, `sort` `code` by number or `updated_at`, with the total) with `requirement.read`; create (`code?`, else the next `REQ-<n>`; `title`, `description`, `acceptance_criteria`, `priority`) as version 1, a draft, with `requirement.create`; a taken code `409 code_taken` (OQ-155) | R4 |
| GET/PATCH | `/api/requirements/:requirementId` | one requirement with its linked tasks, `approved_version`, `change_request_required` and `can_edit` / `can_decide` / `can_link` / `can_propose_change` / `can_request_approval`; `PATCH` with `If-Match`: a content change makes the next version, a draft, until a version is approved, then `409 change_request_required` (BR-011, OQ-176); `status` alone (`implemented`, `verified`, `obsolete`) changes the requirement only, `409 not_approved` while the latest version is not approved (OQ-153, OQ-155) | R4 |
| GET | `/api/requirements/:requirementId/versions`, `…/versions/:version`, `…/diff?from=&to=` | version history newest first with `changed_fields`, `changed_by`, `approved_by`, `approved_at`; one version; a line diff per field (FR-5.6, AC-11) | R4 |
| POST | `/api/requirements/:requirementId/versions/:version/decision` | `{ decision: approved \| rejected, comment? }` on the latest version, once (`409 already_decided`, `409 version_superseded`); `approval.decide`; an `approvals` row and an audit row (OQ-154) | R4 |
| PUT/DELETE | `/api/requirements/:requirementId/tasks/:taskId` | link a task of the same project (again: unchanged), unlink (`204`; none: `404`); `task.write` (FR-5.11, OQ-152) | R4 |
| GET | `/api/requirements/:requirementId/trace` | the traceability chain (T-085, FR-5.10): `steps` in order `specification`, `task`, `code`, `merged`, `qa`, `client_acceptance`, each `done` · `in_progress` · `failed` · `gap` (OQ-186); `specifications` the caller reads and `design_references` (OQ-184); `tasks` with `counted` (not `cancelled`), their own `code` / `merged` / `qa` states and `git` (links and delivery, as `…/tasks/:taskId/links`); `qa_results` of the requirement and its tasks; client `client_approvals`, judged on `judged_version` (the latest approved, else the latest); `can_link_specification`; `requirement.read`, members only (OQ-187) | R4 |
| PUT/DELETE | `/api/requirements/:requirementId/specifications/:documentId` | link a `specification` document of the same project the caller reads (again: unchanged; another type `400 validation_failed`; another project, deleted or unreadable `404`), answering the chain; unlink (`204`; none: `404`); `document.write` (OQ-185) | R4 |
| GET/POST | `/api/projects/:projectId/change-requests` | change requests (T-081, FR-5.8): list latest change first (`status` repeated, `requirement_id`, with the total) with `requirement.read`; raise against a requirement of the project with an approved version (`409 not_approved` otherwise): `requirement_id`, `title`, `description`, `reason`, `impact[] { entity_type, entity_id?, note? }`, `proposed { title?, description?, acceptance_criteria?, priority? }`, `submit` (default a draft), the next `CR-<n>`, `base_version` the requirement's version; `change_request.create`; with an API token an agent's; audited (OQ-176, OQ-177) | R4 |
| GET/PATCH | `/api/change-requests/:changeRequestId` | one change request with `requirement`, `proposed`, `base_version`, `created_by`, `created_via` (`user` / `agent` / `share`), the internal `decision`, `resulting_version`, `can_edit`, `can_decide`; `PATCH` edits a draft or submitted one (`409 not_open` otherwise), a new `proposed` starts from the requirement's latest version; `change_request.create` | R4 |
| POST | `/api/change-requests/:changeRequestId/submit`, `…/withdraw`, `…/decision` | submit a draft (opens the internal approval managers are notified of); withdraw a draft or submitted one (its pending approvals too); decide a submitted one `{ decision, comment? }` (`409 not_submitted`, `already_decided`, `not_open`): approving writes `proposed` over the requirement's latest as its next version, approved and linked to the change request, the versions before unchanged (FR-5.9); `409 nothing_proposed` without a proposal, `409 version_superseded` when the requirement moved past `base_version`; submit and withdraw `change_request.create`, decide `approval.decide`; each audited | R4 |
| GET/POST | `/api/projects/:projectId/approvals`, `/api/approvals/:approvalId/withdraw` | approvals (FR-2.9): list newest first (`status`, `approval_type`, `entity_type` repeated, `entity_id`) for anyone who reads the project, entry = entity, `entity_version`, `target { code, title }`, type, status, `requested_by`, `approver`, `decided_at`, `comment`, `can_withdraw`; ask for one `{ entity_type: requirement \| change_request \| deliverable, entity_id, approval_type: internal \| client }` of a requirement's latest version (internal: the version `pending`, the requirement `in_review`), a submitted change request or a milestone; the same pending one → `409 already_requested`; withdraw a pending request (internal of a requirement: back to `not_requested`); `project.manage`; audited (OQ-177) | R4 |
| GET | `/api/tasks/:taskId/requirements` | the requirements linked to the task and `can_link`; empty without `requirement.read` (AC-12) | R4 |
| POST | `/api/projects/:projectId/change-requests` | change requests | R4 |
| GET/POST | `/api/projects/:projectId/design-references` | design references (T-083, FR-6.3): list latest change first (`q` on title, `requirement_id`, `task_id`, `approval_status` repeated, `outstanding=true`, with the total) with `requirement.read`; publish (`title`, `url` http(s), `requirement_id?`, `task_id?` of the project, else `404` with the issue) with `design_reference.write`; entry = reference with `requirement`, `task`, `progress { total, done, started }`, `outstanding`, `comments`, `version`, `created_by`, `can_edit` / `can_decide` / `can_comment` (OQ-156, OQ-159, OQ-160) | R4 |
| GET/PATCH | `/api/design-references/:designReferenceId` | one reference with its review history (`approvals`, newest first); `PATCH` with `If-Match` (`title`, `url`, `requirement_id`, `task_id`): a new URL withdraws a pending review and sets `not_requested` (OQ-157) | R4 |
| POST | `/api/design-references/:designReferenceId/review`, `…/decision` | ask for a review (`pending`; again while pending: unchanged; approved: `409 already_decided`) with `design_reference.write`; `{ decision: approved \| rejected, comment? }` on the pending review, once (`409 already_decided`, `409 not_in_review`) with `approval.decide` on a design reference; audited (OQ-053, OQ-157) | R4 |
| GET/POST | `/api/design-references/:designReferenceId/comments` | design feedback oldest first; `comment.write` to add (OQ-158) | R4 |
| GET | `/api/projects/:projectId/qa/queue` | tasks ready for testing (T-084, FR-6.4, OQ-162): not cancelled, `in_review` or with a merged pull request linked, until their latest completed result passes; each with its requirements' acceptance criteria (latest approved version, else the draft, with `criteria_version` and `criteria_approved`), pull requests, latest result (with `regression`) and open bugs; latest change first, with the total; `requirement.read` | R4 |
| GET/POST | `/api/projects/:projectId/qa-results` | QA results latest test first (`task_id`, `requirement_id`, `bug_task_id`, `result` repeated, `regression=true`, with the total) with `requirement.read`; record one against a task and/or requirement (`test_status` default `completed`, `result` exactly when completed, `notes`) with `qa_result.write`: the tester is the caller, a completed one is tested now; sends `qa.completed` (FR-2.8, AC-22) | R4 |
| GET/PATCH | `/api/qa-results/:qaResultId` | one result with its task, requirement, bug and `regression` (OQ-165); `PATCH` with `If-Match` (`title`, `notes`, `test_status`, `result`) only while not completed (`409 already_completed`); completing sets tester and time (OQ-163) | R4 |
| POST | `/api/qa-results/:qaResultId/bug` | file a bug from a failed result, once (`409 not_failed`, `409 bug_filed`): a task `type = bug`, status `todo`, linked to the result's requirement and the tested task's requirements; `{ title?, description? }`; `qa_result.write`; sends `task.changed` and `qa.completed` (OQ-013, OQ-163) | R4 |
| GET/POST | `/api/projects/:projectId/approvals` | collaboration | R4 |
| GET/POST/PATCH/DELETE | `/api/projects/:projectId/shares`, `…/:shareId` | project shares (T-082, FR-10.3, FR-10.4): live first, then revoked ones as history; create `{ organization_slug, permissions[] }` (flags `read_only`, `task_visibility`, `document_visibility`, `approval`, `comment`, at least one; unknown slug `404`, own organization `400`, a second live share `409 already_shared`); `PATCH { permissions }` on a live share; `DELETE` revokes (again: unchanged); each audited; `project.manage` (OQ-166) | R4 |
| GET | `/api/organizations/:orgId/shared-projects` | projects other organizations share with this one, by name, with the owning organization and the flags; any active member (AC-23) | R4 |
| GET | `/api/portal/projects/:projectId`, `…/documents`, `…/documents/:documentId` | the client portal (FR-6.5): what a live share held by the caller's organization shows (OQ-167); documents need `document_visibility` (else `403`) and list visibility `shared` only; read in the caller's own tenant through the share-scoped RLS branch (OQ-168); a project not shared, or a revoked share, is `404` on the next request (AC-28, OQ-169) | R4 |
| GET/POST | `/api/portal/projects/:projectId/requirements`, `…/approvals/:approvalId`, `…/approvals/:approvalId/decision`, `…/change-requests` | a client with `approval` (T-081, AC-24, OQ-178): the approved requirements, each at its latest approved version; one approval asked of the client with what it is about (the requirement version, the change request with its proposal, the milestone); deciding it `{ decision, comment? }` once (`409 already_decided`), a sign-off that changes nothing of what it names; a change request against an approved requirement, submitted at once (`created_via = share`). Writes run in the client's own tenant through the share policies (`share_insert`, `share_update`) and are audited in the project's organization with the client as author; without `approval`, or `read_only` → `403`; revoked → `404` | R4 |
| GET | `/api/notifications?organization_id=` | the caller's notifications in an active-member organization, newest first, `unread=true` for unread only; `total` and `unread` (every unread one still visible); a project the caller no longer reads drops out (FR-12.1, OQ-170) | R4 |
| POST | `/api/notifications/read` | mark the caller's notifications read: `ids` (at most 100), or all in the organization; answers `{ updated, unread }`; another user's ids change nothing (OQ-170) | R4 |
| GET, PUT | `/api/notification-settings` | the caller's settings in the organization: `disabled_kinds` for every project, and per project `muted` / `disabled_kinds`; `PUT` with `project_id` null sets the default; `muted` needs a project the caller reads (`404` otherwise); a project back to defaults is removed (FR-12.2, OQ-171) | R4 |
| GET, POST | `/api/projects/:projectId/documentation-sources` | the project's Notion sources without tokens / add one: `name`, `token`, `pages`, `databases` (at least one), `categories` per parent id (OQ-151); `201`; owners, admins, managers; audited `documentation_source.created` (FR-11.7, OQ-175) | R5 |
| DELETE | `/api/projects/:projectId/documentation-sources/:sourceId` | remove a source: no longer read, its documents stay; `204`; audited `documentation_source.removed` | R5 |
| GET | `/api/projects/:projectId/task-trackers` | the project's Linear and Jira credentials without tokens: `provider`, `site`, `email`, `updated_at`, `webhook_secret_set_at`; owners, admins, managers (FR-13.1, OQ-188) | R5 |
| PUT, DELETE | `/api/projects/:projectId/task-trackers/:provider` | set or replace (`linear`: `token`; `jira`: `https://` `site`, `email`, `token`; `200`, `503` without `SECRETS_ENCRYPTION_KEY`) / remove (`204`: the next sync reports them missing, tasks stay); audited `task_tracker.set`, `.rotated`, `.removed`, never with the token | R5 |
| PUT, DELETE | `/api/projects/:projectId/task-trackers/:provider/webhook` | set or replace the tracker's webhook signing secret (`secret`; `404` without credentials, `503` without `SECRETS_ENCRYPTION_KEY`) / remove it (`204`, `404` when none; deliveries are refused again); audited `task_tracker.webhook_set`, `.webhook_removed`, never with the secret (T-128, OQ-189) | R5 |

## SSE

`GET /api/events/stream?project_id=…` → `text/event-stream`. Each message: `event: <change type>`,
`data: { entity_type, entity_id, project_id, change, occurred_at }`. Change types: `task.changed`,
`pull_request.merged`, `requirement.approved`, `document.published`, `qa.completed`, `milestone.changed`.
Only changes the subscriber may read are sent (FR-9.14). Heartbeat comment every 25 s.

- **Route.** Defined in `packages/contracts/src/api/events.ts` with `stream: true`: OpenAPI documents the 200 as
  `text/event-stream` whose `data` is `ProjectChange`; the typed client refuses it (the browser uses
  `EventSource`, which sends the session cookie). A first comment `: connected` follows the headers.
- **Opening.** `401 unauthorized` without a session, `400 validation_failed` without a UUID `project_id`,
  `404 not_found` for a project the caller may not read (whether or not it exists, as OQ-070).
- **`change`** is `created`, `updated` or `deleted` (OQ-082); `entity_type` follows the change type: `task`,
  `pull_request`, `requirement`, `document`, `qa_result`, `milestone`. Identifiers only: clients refetch (OQ-081).
- **Filtering.** Each message is checked against the session and the caller's current grants with its entity's
  read action: `task.read`, `document.read` with the document's own visibility, else `project.read` (OQ-085).
  A message the caller may not read is skipped. A member of an organization the project is shared with opens the
  stream through the live share and gets only `task` (with `task_visibility`), shared `document` (with
  `document_visibility`) and `milestone` changes (OQ-169).
- **Revocation (NFR-17).** A signed-out or expired session, lost read access to the project, or a revoked share ends
  the stream at the next message; reconnecting answers `401` or `404` (OQ-083, AC-28).
- **No replay.** Messages carry no `id:`; after a reconnect the client refetches what it shows (OQ-084).
- **Source.** Writers call `notifyProjectChange(tx, notice)` (`packages/db`) in the transaction that applies the
  change; PostgreSQL delivers on commit only, on channel `project_changes` (OQ-081).
