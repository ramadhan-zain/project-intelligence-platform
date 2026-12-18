# T-039 — Audit log service

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** S
**Satisfies:** FR-10.5, AC-30 · **Depends on:** T-024 · **Gated by:** —
**Files:** `packages/db/src/audit.ts`, `apps/api/src/routes/audit.ts`, `packages/contracts/src/api/audit.ts` (OQ-079)

## Goal

Every sensitive write listed in OQ-030 records actor, action, target, before / after and time, through one service used by REST, MCP and worker paths.

## Acceptance

- [x] Each OQ-030 action has a test asserting an audit row
- [x] Audit read endpoint for org admins only
- [x] Tests: `tests/integration/api/audit.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: T-031 added `recordAudit(tx, entry)` (`packages/db/src/audit.ts`) and audits organization
  membership changes with it (`member.*`). Build the service on it. Not yet audited: invitation create / revoke /
  accept (memberships created through T-119).
- 2026-12-18: the service stays in `packages/db/src/audit.ts` (OQ-079), shared by REST, MCP and worker; the
  action list `AUDIT_ACTIONS` in contracts is what `recordAudit` accepts, and the test fails unless every listed
  action writes its row (OQ-080). Added: invitation created / resent / revoked / accepted, integration secret
  set / rotated, integration and API token created / revoked; `organization.created` moved into
  `insertOrganization`, so sign-up and GitHub sign-up are audited too. Default actor `system` when the context
  has no user. Remaining OQ-030 actions are acceptance boxes on T-035, T-040, T-064, T-080, T-081, T-082.
