# T-080 — Requirements management

**Phase:** 4 — Services / API · **Release:** R4 · **Status:** done 2026-12-29 · **Size:** L
**Satisfies:** FR-2.3, FR-5.6, FR-5.7, FR-5.11, AC-11, AC-12 · **Depends on:** T-026, T-070 · **Gated by:** —
**Files:** `apps/api/src/routes/requirements.ts`, `packages/db/src/requirements.ts`, `packages/contracts/src/api/requirements.ts`, `apps/web/src/app/[orgSlug]/p/[projectId]/requirements/`, `apps/web/src/components/requirements/`

## Goal

Requirements with codes, acceptance criteria, approval status and full version history can be created, approved and linked to tasks, in API and UI.

## Acceptance

- [x] Approved version immutable; edits create a draft version
- [x] Requirement ↔ task links visible from both sides
- [x] Version history and diff shown
- [x] Requirement approval audited: action added to `AUDIT_ACTIONS`, a test asserts the row (OQ-030, OQ-080)
- [x] Tests: `tests/integration/api/requirements.test.ts`, `tests/e2e/requirements.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-28: OQ-152 – OQ-155 (assumed). Migration `0027_requirement_task_links`: the link table (RLS, in the
  `requirements` context kind), `app.find_requirement_scope`. `packages/db/src/requirements.ts`: create (next
  `REQ-<n>` under a per-project transaction lock), update (a content change inserts the next version as a draft;
  a status alone changes the requirement), decide (latest version only, once; writes the version, the requirement,
  an `approvals` row and the audit row), versions with `changed_fields` from the version before, links. REST
  contract 1.23 (11 routes, error codes `code_taken`, `already_decided`, `version_superseded`, `not_approved`),
  `requirement.read` (every project role, no share yet), `AUDIT_ACTIONS` + `requirement.approved` /
  `requirement.rejected`; SSE reads requirements with `requirement.read`. Context engine: `link` joins
  `related_by` and related tasks (MCP tools contract 1.3). Web: *Requirements* in the project nav, list, detail
  (edit, approve / reject with comment, set status, link tasks), history with a per-field diff; the task detail's
  *Requirements* panel. The UAT seed creates `REQ-1` / `REQ-2` through the API (verified on a fresh database).
  `biome.json` `files.maxSize` 4 MiB: the unformatted `openapi.json` passed 1 MiB.
- 2026-12-29: closed. Lint clean; unit 681 + web 4 passed; integration 52 files, 669 passed; e2e 12 passed
  (incl. `requirements.spec.ts`) against the dev stack; trace 189/189. OQ-152 – OQ-155 stay assumed. Follow-ups
  already in the backlog: approval requests (T-081), requirement access through a share (T-082).
