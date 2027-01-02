# Decisions

A decision is binding; changing one is a contract change. Cite D-numbers from code comments, tasks and
commits. Long-form architecture decisions go to `adr/ADR-nnn-<slug>.md`.

| # | Decision | OQ | State |
|---|---|---|---|
| D-001 | Deployables and stack: pnpm TypeScript monorepo with web, api, worker, mcp, contracts | — | binding |
| D-002 | Production runtime: Docker Compose on a single host | — | binding |
| D-003 | One version for the whole repository, tag `vX.Y.Z` | — | binding |
| D-004 | Internal product, no external client | — | binding |
| D-005 | Remote: public GitHub repository `ramadhan-zain/project-intelligence-platform`, default branch `main` | OQ-027 | binding |
| D-006 | Task views: Kanban view on the task board and a Gantt view of the project schedule | OQ-035 | binding |
| D-007 | Database migrations are forward-only; rollback = restore the pre-deploy backup | OQ-036 | binding |
| D-008 | Source requirements signed off against `PIP-dev-spec.md` v1.2; later requirement changes go through D-numbers | OQ-001 | binding |
| D-009 | Auth endpoints are REST contract routes calling Better Auth's server API; only the OAuth callback uses its handler | OQ-057 | binding |
| D-010 | GitHub webhook fixtures come from documented example payloads (octokit/webhooks), not a test GitHub App; a real recording replaces one when needed and before T-040 is verified | OQ-136 | binding |
| D-011 | Resource allocation in the management view is the open-task count per assignee per project; no capacity model | OQ-015 | binding |

## D-001 — Deployables and stack

* **Question:** Which deployables and stack? Source §3.2 recommends Next.js, Fastify, PostgreSQL, Redis + BullMQ, SSE, MCP, Docker.
* **Answer:** Accept the recommendation. One pnpm workspace in TypeScript: `apps/web` (Next.js), `apps/api`
  (Fastify: REST, SSE, webhook intake), `apps/worker` (BullMQ), `apps/mcp` (MCP server),
  `packages/contracts` (shared zod schemas, enums, constants, typed client), `packages/db` (schema, migrations).
* **Agreed by:** product owner (bootstrap interview).
* **Date:** 2026-11-20.

## D-002 — Production runtime

* **Question:** Where does production run?
* **Answer:** Docker Compose on one host. Dev compose and prod stack run the same services and images.
* **Agreed by:** product owner (bootstrap interview).
* **Date:** 2026-11-20.

## D-003 — Release model

* **Question:** One version or per package?
* **Answer:** One version for the whole repository, git tag `vX.Y.Z`. Adapter versions (FR-3.18) are a
  field of the adapter contract, not separate package releases.
* **Agreed by:** product owner (bootstrap interview).
* **Date:** 2026-11-20.

## D-004 — Ownership

* **Question:** Who is the product for?
* **Answer:** Internal product of the repository owner's organization. "Client" in the spec is a user role.
* **Agreed by:** product owner (bootstrap interview).
* **Date:** 2026-11-20.

## D-005 — Git remote

* **Question:** Where does the code live (OQ-027)?
* **Answer:** `https://github.com/ramadhan-zain/project-intelligence-platform`, public, personal account,
  default branch `main` (created on first push). Public visibility means rulesets work on the free plan.
* **Agreed by:** product owner (created the repository).
* **Date:** 2026-11-20.

## D-006 — Task views: Kanban and Gantt

* **Question:** Which views does the task UI offer? The source (§7.1, §8.2) lists task features and
  milestones but names no layout.
* **Answer:** Two views besides the task list.
  * **Kanban view** on the task board (T-073): one column per canonical status. Dragging a card changes
    its status only where the platform is the authoritative source (BR-002, BR-004). Cards for
    source-owned tasks are locked and show the reason, same as every other source-owned field.
  * **Gantt view** (T-078): tasks as bars from start to due date, grouped by milestone, with milestone
    markers and dependency links. Where bar dates come from: OQ-035.
* **Agreed by:** product owner (session after bootstrap; reference was a task-progress dashboard
  of another project, see T-077 notes).
* **Date:** 2026-11-20.

## D-007 — Database migrations are forward-only

* **Question:** OQ-036. drizzle-kit (OQ-005) generates no down migrations; RELEASE.md asks each migration
  to be reversible or listed as "restore from backup to roll back".
* **Answer:** Migrations are forward-only. Rolling back a release that carries migrations means restoring
  the pre-deploy backup (RELEASE.md §3); every such release says so under **Deployment**. Destructive
  schema changes are split expand → migrate → contract across releases, so the previous release still
  runs on the new schema.
* **Agreed by:** tech lead (T-020 session).
* **Date:** 2026-11-21.

## D-008 — Source requirements signed off

* **Question:** OQ-001. The source document's status is Draft; is `PIP-dev-spec.md` a complete and
  faithful restructuring of it?
* **Answer:** Signed off. Every source section with requirements has IDs in the dev spec (§16 maps
  one-to-one to AC-1–AC-30). Gaps found in the review are recorded as OQ-037 (client approval workflow),
  OQ-038 (`get_related_requirements` MCP tool), OQ-039 (release entity) and OQ-040 (§15 vs §18 on extra
  providers); §1.2, §1.3, §3.1 and §19 are context and carry no IDs. From now on a requirement is added,
  changed or removed only through a D-number, and the dev spec version is bumped.
* **Agreed by:** product owner (T-001 session).
* **Date:** 2026-11-24.

## D-009 — Auth endpoints are contract routes

* **Question:** OQ-057. Better Auth's own handler answers errors as `{ code, message }`, which breaks the
  `ApiError` envelope and leaves the routes out of OpenAPI.
* **Answer:** Every JSON auth endpoint (`/api/auth/sign-up`, `sign-in`, `sign-in/github`, `sign-out`,
  `session`) is defined once in `packages/contracts` and handled in `apps/api/src/auth/` by calling
  `auth.api.*` server-side, so it validates, documents and fails like every other route. Better Auth's own
  sign-up endpoint is disabled; password sign-up is ours so user, organization and owner membership commit in
  one transaction. Only the browser redirect `GET /api/auth/callback/:provider` goes through `auth.handler`;
  it answers with a redirect, and a failure lands on the caller's `error_path` with `?error=<code>` rather
  than a JSON body.
* **Agreed by:** tech lead (T-030 session).
* **Date:** 2026-12-18.

## D-010 — GitHub webhook fixtures from documented examples

* **Question:** OQ-136. T-003 asked for a test GitHub organization and App with recorded deliveries, which
  needs manual setup on GitHub and a second account for reviews, and blocked the mock (T-045) and the GitHub
  chain behind it (T-040 → T-043 → T-073).
* **Answer:** `tools/github_mock/fixtures/` holds one payload per consumed event and action, built from the
  payload examples of octokit/webhooks (pinned commit, MIT) because GitHub's docs pages list fields without full
  examples, adjusted to the sample repositories of `tests/fixtures/repos`. `manifest.json` records each file's
  event, action, delivery, source and adjustments. A recording from a real test App replaces a fixture when a
  documented shape proves wrong, and before T-040 is verified against GitHub (`github-integration.md`
  §Fixtures).
* **Agreed by:** product owner and tech lead (T-003 session).
* **Date:** 2026-12-23.

## D-011 — Resource allocation is open-task counts

* **Question:** OQ-015. Source §8.6 lists "Resource allocation" for the management view, but the source
  has no capacity model: tasks carry an assignee and a status, with no estimates, points, hours or
  per-person capacity, and §18 keeps cross-project resource planning as future work.
* **Answer:** Resource allocation (FR-6.6, T-088) shows the open-task count per assignee per project,
  nothing more. An open task is one that is neither done nor cancelled, as for the risk flags (OQ-097).
  No estimates, capacity or load-against-capacity; those stay future (§18) and would need their own
  tasks.
* **Agreed by:** product owner (T-005 session).
* **Date:** 2027-01-01.
