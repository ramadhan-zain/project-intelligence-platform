# T-071 — Organization admin screens

**Phase:** 8 — UI · **Release:** R1 · **Status:** done 2026-12-19 · **Size:** S
**Satisfies:** FR-1.1, FR-1.2 · **Depends on:** T-070, T-031, T-119 · **Gated by:** —
**Files:** `apps/web/src/app/(org)/settings/`

## Goal

Organization admins edit settings and manage members and invitations in the dashboard.

## Acceptance

- [x] Invite, change role, deactivate flows work end to end
- [x] Non-admins do not see the screens
- [x] Tests: `tests/e2e/org-admin.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-17: design (T-069): [S-04 organization admin](../../design/wireframes/04-org-admin.html); [screens.md](../../design/screens.md) S-04; REST needs R-02–R-04.
- 2026-12-19: done. `/:orgSlug/settings` (S-04; route per screens.md rather than the bootstrap `(org)` folder):
  General (name, slug with `If-Match`; a new slug moves the page), members (search, role and status filters, 50 a
  page with the API's cursors, role select, suspend / reactivate, remove with confirmation; the last owner's
  controls disabled with the reason), invitations (pending and expired, resend, revoke; invite dialog takes several
  e-mails and shows each new link once, for sending by hand when mail is off). Owners may offer `owner`; admins
  not (OQ-062). The sidebar link shows for owners and admins only; anyone else opening the route gets the 403
  page. API errors (`last_owner`, `member_in_use`, …) appear as their message. Test:
  `tests/e2e/org-admin.spec.ts` (invite → join by link as member → no link and 403 → role change, suspend,
  reactivate → admin sees the screen), passed against `make dev-up`.
