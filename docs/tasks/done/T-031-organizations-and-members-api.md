# T-031 — Organizations and members api

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** S
**Satisfies:** FR-1.1, FR-1.2 · **Depends on:** T-030 · **Gated by:** —
**Files:** `apps/api/src/routes/organizations.ts`

## Goal

Organization settings and membership (role, status) can be read and managed through the API by authorized members.

## Acceptance

- [x] Owner / admin can change roles and deactivate members; others get 403
- [x] Membership changes audited (T-039)
- [x] Tests: `tests/integration/api/organizations.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: started. Gaps raised and assumed: OQ-067 (owner changes, last owner), OQ-068 (remove vs foreign
  keys), OQ-069 (organization `PATCH` scope, `If-Match`). Audit: T-039 not done, so `recordAudit(tx, entry)` in
  `packages/db/src/audit.ts` writes the entry in the change's transaction; T-039 builds its service and read
  endpoint on it.
- 2026-12-18: R-03 and R-04 routes in `apps/api/src/routes/organizations.ts`; data layer
  `packages/db/src/organizations.ts`; migration `0008_organization_version.sql` adds `organizations.version`.
  Reads: any active member (the members list feeds pickers); changes: owner and admin. Membership changes lock
  the organization row (`for no key update`) and re-read the actor's membership under that lock, so the
  last-owner check and the actor's role cannot race. `canChangeMembership` (domain) holds the OQ-067 role rule.
  `requireAdmin` moved from the invitation routes to `apps/api/src/membership.ts`. Audit actions:
  `member.role_changed`, `member.suspended`, `member.reactivated`, `member.removed` (target
  `organization_member`). Members list cursor is an opaque offset. REST contract 1.3.
- 2026-12-18: closed. Lint, unit (221) and integration (250) tests pass; trace green. OQ-067–OQ-069 stay
  `assumed` (PO to confirm), no D-number. Not built here: `POST /api/organizations` (create another
  organization) → T-120. Invitation create / revoke / accept not yet audited → noted on T-039.
