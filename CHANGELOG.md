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

### Deployment

- First deployment: follow `docs/DEPLOYMENT.md` from step 0.
- Apps now connect as `pip_app`; set `APP_DB_PASSWORD` and run migrations before starting them. Local:
  `make dev-env` adds the new keys to an existing `infra/.env` [T-020].
- Migrations are forward-only: roll back by restoring the pre-deploy backup (D-007) [T-020].
- New migration `0001_tenancy`: run `make db-migrate` before starting the apps [T-021].
- New migration `0002_tasks`: run `make db-migrate` before starting the apps [T-022].
- New migration `0004_documents`: run `make db-migrate` before starting the apps [T-023].

[Unreleased]: https://github.com/ramadhan-zain/project-intelligence-platform/commits/main
