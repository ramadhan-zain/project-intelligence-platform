# T-071 — Organization admin screens

**Phase:** 8 — UI · **Release:** R1 · **Status:** blocked (by T-070, T-031, T-119) · **Size:** S
**Satisfies:** FR-1.1, FR-1.2 · **Depends on:** T-070, T-031, T-119 · **Gated by:** —
**Files:** `apps/web/src/app/(org)/settings/`

## Goal

Organization admins edit settings and manage members and invitations in the dashboard.

## Acceptance

- [ ] Invite, change role, deactivate flows work end to end
- [ ] Non-admins do not see the screens
- [ ] Tests: `tests/e2e/org-admin.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-17: design (T-069): [S-04 organization admin](../../design/wireframes/04-org-admin.html); [screens.md](../../design/screens.md) S-04; REST needs R-02–R-04.
