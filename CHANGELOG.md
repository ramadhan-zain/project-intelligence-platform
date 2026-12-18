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

### Fixed

- `/health` answers 503 with the dependency `down` when its check throws or hangs (1.5 s), instead of 500 [T-112].

### Deployment

- First deployment: follow `docs/DEPLOYMENT.md` from step 0.
- Apps now connect as `pip_app`; set `APP_DB_PASSWORD` and run migrations before starting them. Local:
  `make dev-env` adds the new keys to an existing `infra/.env` [T-020].
- Migrations are forward-only: roll back by restoring the pre-deploy backup (D-007) [T-020].
- New migration `0001_tenancy`: run `make db-migrate` before starting the apps [T-021].
- New migration `0002_tasks`: run `make db-migrate` before starting the apps [T-022].
- New migration `0004_documents`: run `make db-migrate` before starting the apps [T-023].
- New migration `0006_auth`: run `make db-migrate` before starting the apps [T-030].
- The API now needs `PUBLIC_URL` (the origin users reach, e.g. `https://pip.example.com`) and a `SESSION_SECRET`
  of at least 32 characters; GitHub sign-in needs `GITHUB_OAUTH_CLIENT_ID` / `GITHUB_OAUTH_CLIENT_SECRET` with
  callback `$PUBLIC_URL/api/auth/callback/github`. Local: `make dev-env` adds `PUBLIC_URL` [T-030].
- New migration `0007_invitations`: run `make db-migrate` before starting the apps [T-119].
- Invitation and password-reset e-mails need `SMTP_URL` and `MAIL_FROM` (`MAIL_FROM` required when `SMTP_URL`
  is set). Without `SMTP_URL` nothing is sent; admins copy invitation links from the API response [T-119].
- New migration `0008_organization_version`: run `make db-migrate` before starting the apps [T-031].
- New migration `0009_project_version`: run `make db-migrate` before starting the apps [T-032].

[Unreleased]: https://github.com/ramadhan-zain/project-intelligence-platform/commits/main
