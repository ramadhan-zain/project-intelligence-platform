# T-017 — Permission evaluation

**Phase:** 2 — Domain · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** M
**Satisfies:** FR-1.5, FR-10.2, FR-10.4, BR-014, BR-015 · **Depends on:** — · **Gated by:** —
**Files:** `packages/domain/src/permissions.ts`, `docs/ARCHITECTURE.md`

## Goal

A pure permission evaluator answers `can(actor, action, resource)` from organization roles, project roles and project shares, matching the matrix in `ARCHITECTURE.md` §6.

## Acceptance

- [x] Every cell of the matrix covered by a table-driven test
- [x] Shared-org (client) members see only what the share grants; internal activity and private docs denied (BR-014)
- [x] A share never grants anything outside its project (BR-015)
- [x] Tests: `tests/unit/domain/permissions.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: `can(actor, action, resource)` in `packages/domain/src/permissions.ts`; the actor carries every
  membership and share, so BR-015 is decided by the evaluator, not the caller. Gaps recorded as OQ-051 (members
  without a project role, owner / admin reach, inactive memberships), OQ-052 (share flags, `client` role),
  OQ-053 (designer approvals), OQ-054 (`project_members.permissions` unused). Role and visibility lists are
  copied in the domain (it has no dependencies) and a unit test keeps them equal to `@pip/db`.
  Root `package.json` gains `@pip/domain` as a dev dependency for the tests. `make lint` needs Node 22: depcruise
  refuses Node 23 (pinning is T-118).
