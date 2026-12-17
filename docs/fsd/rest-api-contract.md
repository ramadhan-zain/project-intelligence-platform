# REST API contract

**Version:** 1.0 (2026-12-17, frozen by T-012) — grows by minor versions as tasks add routes; a breaking change
needs a major version.
**Changelog:** 0.1 initial route list from source §10.2 (FR-8.4). 1.0 base conventions frozen: error envelope
and codes, lists, filters, sort, versioning, auth, typed client (T-012, input: `docs/design/screens.md` §6).
**Schema source:** route definitions in `packages/contracts/src/api/` (`ROUTES`), each defined once: `apps/api`
registers and validates it, `apps/api/src/openapi.ts` documents it, the typed client
(`packages/contracts/src/client.ts`) derives its types from it. Snapshot `apps/api/openapi.json` (OpenAPI 3.1)
is checked by `tests/contract/openapi.test.ts`; after an intended change run `make schemas` and commit the diff.

## Conventions

**Base path** `/api` (except `/health`). JSON in and out, `snake_case` fields.

**Auth.** Session cookie (web, OQ-002; cookie name fixed by T-030) or `Authorization: Bearer <API token>`
(agents, OQ-020). Routes are `none` (public) or `member`.

**Errors.** Every non-2xx body is `ApiError`: `{ error, message, issues?, current? }`.

| `error` | HTTP | When |
|---|---|---|
| `bad_request` | 400 (or the 4xx Fastify raised) | malformed request: invalid JSON, wrong content type |
| `validation_failed` | 400 | params, query or body fail the route schema; `issues: [{ field, message }]`, `field` like `body.title` |
| `unauthorized` | 401 | no or invalid session / token |
| `forbidden` | 403 | caller may read the resource but not do this |
| `not_found` | 404 | unknown route, or a resource the caller may not read (never 403: no leak) |
| `version_conflict` | 409 | `If-Match` is stale; `current` carries the current record |
| `source_owned` | 422 | write to a source-owned field (FR-8.3); `issues: [{ field, owner, source_path }]` |
| `internal` | 500 | anything else; the message is always "Internal server error" (no leak) |

**Lists.** `?cursor=&limit=` — `limit` default 50, max 100; the cursor is opaque. Response
`{ items, next_cursor, total? }`: `next_cursor` is `null` on the last page; `total` only where a screen shows a
count. Kanban columns load per status (OQ-047).

**Filters and sort.** Filters are repeated query parameters (`?status=todo&status=blocked`), parsed to an
array even when given once. Sort: `?sort=field` ascending, `?sort=-field` descending, from a per-route list.

**Versioning.** Every mutable resource returns `version`. `PATCH` takes `If-Match: <version>` and answers
`409 version_conflict` with the current record.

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
| POST | `/api/auth/*` | sign-in / sign-out / invitations (OQ-002, OQ-028) | R1 |
| GET/POST | `/api/organizations`, `/api/organizations/:orgId/members` | organizations, members | R1 |
| GET/POST/PATCH | `/api/projects`, `/api/projects/:projectId` | projects | R1 |
| GET/POST | `/api/projects/:projectId/members` | project members | R1 |
| GET/POST | `/api/projects/:projectId/repositories` | register repositories | R1 |
| GET/POST/PATCH | `/api/projects/:projectId/tasks`, `/api/tasks/:taskId` | tasks (`PATCH` checks source ownership, FR-8.3) | R1 |
| POST | `/api/tasks/:taskId/comments` | comments | R1 |
| GET/POST/PATCH | `/api/projects/:projectId/documents`, `/api/documents/:id`, `/api/documents/:id/versions` | documents, history, restore | R1 |
| GET | `/api/projects/:projectId/activity` | timeline | R1 |
| GET | `/api/events/stream?project_id=` | SSE stream (FR-9.13) | R1 |
| POST | `/api/integrations/events` | event intake (event-envelope-contract.md) | R2 |
| POST | `/api/webhooks/github` | GitHub webhooks (github-integration.md) | R2 |
| GET/POST | `/api/repositories/:id/integration`, `/sync`, `/health` | integration config, trigger sync, diagnostics | R2 |
| GET | `/api/projects/:projectId/context/*` | context engine (overview, tasks, activity, decisions, requirements) | R3 |
| GET/POST | `/api/tokens` | API tokens | R3 |
| GET/POST/PATCH | `/api/projects/:projectId/requirements`, `/api/requirements/:id/versions` | requirements | R4 |
| POST | `/api/projects/:projectId/change-requests` | change requests | R4 |
| GET/POST | `/api/projects/:projectId/approvals`, `/qa-results`, `/design-references`, `/shares` | collaboration | R4 |
| GET | `/api/reports/*` | reports | R4 |

## SSE

`GET /api/events/stream?project_id=…` → `text/event-stream`. Each message: `event: <change type>`,
`data: { entity_type, entity_id, project_id, change, occurred_at }`. Change types: `task.changed`,
`pull_request.merged`, `requirement.approved`, `document.published`, `qa.completed`, `milestone.changed`.
Only changes the subscriber may read are sent (FR-9.14). Heartbeat comment every 25 s.
