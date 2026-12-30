# T-081 — Change requests and approvals

**Phase:** 4 — Services / API · **Release:** R4 · **Status:** done 2026-12-30 · **Size:** L
**Satisfies:** FR-5.8, FR-5.9, FR-2.9, BR-011, AC-24 · **Depends on:** T-080 · **Gated by:** —
**Files:** `apps/api/src/routes/change-requests.ts` (approvals too), `packages/db/src/change-requests.ts`

## Goal

Change requests against approved requirements carry reason and impact and go through an approval workflow (including client approvers); approval creates a new requirement version and keeps the original.

## Acceptance

- [x] CR approval → new requirement version; original approved version unchanged and viewable
- [x] Clients with approval permission can submit approvals and CRs; others cannot
- [x] MCP `create_change_request` now creates real CRs
- [x] CR decisions and approvals audited: actions added to `AUDIT_ACTIONS`, a test asserts each row (OQ-030, OQ-080)
- [x] Tests: `tests/integration/api/change-requests.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-30: OQ-176 – OQ-178 (approved by the owner in session). Migration `0034_change_requests`:
  `change_requests.proposed` / `base_version` / `created_via`, `requirement_versions.change_request_id`; share
  write policies (`share_insert` on change requests, approvals and the audit log, `share_update` on client
  approvals, `share_bump` on `context_versions`), `app.share_writes`, `app.next_change_request_code`, a trigger
  that lets a client change only the decision of an approval, and scope lookups for change requests and approvals.
  `packages/db/src/change-requests.ts` holds the workflow; `updateRequirement` refuses a content edit once a version
  is approved (`change_request_required`) and withdraws pending internal approvals on a new draft;
  `decideRequirementVersion` settles a pending internal approval instead of adding one. REST 1.29: 14 routes in
  `apps/api/src/routes/change-requests.ts` (the task named a separate `approvals.ts`; one file keeps the shared
  standing and error mapping), requirement fields `change_request_required`, `can_propose_change`,
  `can_request_approval`, five error codes. MCP 1.4: `create_change_request` stores a draft, `title?`,
  `proposed?`, `invalid_arguments` for a requirement without an approved version. `recordAudit` takes
  `organization: "share"` for a client's write. Web: a *Change requests* panel on the requirement page (propose,
  submit, approve / reject with a comment, withdraw; *Edit* hidden once approved), *Ask for approval* and *Ask
  client to approve*; the portal reviews and decides pending approvals, lists approved requirements and sends a
  change request. Tests: `change-requests.test.ts` (6), the audit, isolation, MCP write-tool, requirement and QA
  tests updated for the new rule and routes; e2e `requirements.spec.ts` now goes through a change request.
  UAT AC-11 and AC-24 rewritten. Playwright e2e: 15 passed against the dev stack rebuilt with migration 0034.
- 2026-12-30: closed. Checks: `make lint` clean, `make test` 695 + 4 passed, `make test-integration` 725 passed,
  Playwright 15 passed, `tools/trace.py` 189 / 189. OQ-176 – OQ-178 stay `assumed` (no D-nnn), as for earlier
  R4 tasks. Follow-ups, left to the tasks that need them: the change request status `implemented` is not set in
  R4 (T-085's chain decides when); *Ask client to approve* is offered whether or not the project is shared; no
  Playwright test of the portal's approval and change request yet (UAT AC-24 covers it by hand).

