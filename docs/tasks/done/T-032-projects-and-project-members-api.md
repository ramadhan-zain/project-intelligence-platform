# T-032 — Projects and project members api

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** M
**Satisfies:** FR-1.3, FR-1.4, FR-1.5 · **Depends on:** T-030, T-017 · **Gated by:** —
**Files:** `apps/api/src/routes/projects.ts`

## Goal

Projects and project members are managed through the API, with permission checks from the domain evaluator on every route.

## Acceptance

- [x] Project fields of FR-1.3 validated by contracts schemas
- [x] Every route calls the permission evaluator; matrix spot-checked in tests
- [x] Member role changes audited
- [x] Tests: `tests/integration/api/projects.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: started. Positions taken as `assumed`: OQ-070 (organization lookup for `/api/projects/:projectId`
  through `app.find_project_organization`), OQ-071 (owner/admin create, new action `project.create`; project
  manager is a label), OQ-072 (project member rules), OQ-073 (`permissions` read-only), OQ-074 (R-05 fields
  waiting on T-018 / T-117). Migration `0009_project_version` adds `projects.version` for `If-Match`. REST
  contract 1.4. `If-Match` and cursor helpers moved to `apps/api/src/lib/http.ts` for both resource routes.
- 2026-12-18: R-05 – R-07 routes in `apps/api/src/routes/projects.ts`; data layer `packages/db/src/projects.ts`;
  schemas `packages/contracts/src/api/projects.ts`. Every route goes through `requireMember` + `can(...,
  "project.create")` or `requireProject` (`project.read`, then `project.manage` for writes); the list query
  reads only what the caller may see and the evaluator filters each row again. No read access → `404`, read but
  no manage → `403`. Audit actions: `project.created`, `project.updated`, `project_member.added`,
  `project_member.role_changed`, `project_member.removed`; a patch or role change that changes nothing writes
  nothing. `PATCH` needs `If-Match` (`version_conflict` carries the current project). Existing code
  `already_member` now also answers a second project membership.
- 2026-12-18: closed. Lint, unit (248) and integration (278) tests pass; trace green (189/189). One of five
  integration runs exited 2 with no failing test captured; four reruns clean. OQ-070 – OQ-074 stay `assumed`
  (PO / TL to confirm), no D-number. Handed on: `progress` and `settings.progress_rule` → T-117 (with T-018);
  reach for members of a sharing organization through `app.find_project_organization` → T-082.
