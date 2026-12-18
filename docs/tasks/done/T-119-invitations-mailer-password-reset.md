# T-119 — Invitations, mailer and password reset

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** M
**Satisfies:** FR-1.2 · **Depends on:** T-030, T-027 · **Gated by:** —
**Files:** `apps/api/src/auth/`, `apps/api/src/mail/`, `packages/contracts/src/api/`, `packages/db/src/schema/`

## Goal

Organization admins invite members by e-mail link and the invitee joins that organization only (OQ-028, OQ-055); e-mails go out through SMTP or a capture transport (OQ-056); users reset a forgotten password by e-mail link (OQ-060). Routes R-02 in `docs/design/screens.md` §6.

## Acceptance

- [x] `invitations` table, organization-scoped under RLS; token stored only as a hash (as T-027), shown once in the link; states pending / accepted / declined / revoked / expired
- [x] Admin routes: create, list, resend, revoke; non-admins → `403 forbidden`
- [x] Public routes: read by token, accept, decline; accepting joins the invited organization only (active membership, `email_verified` set); expired / reused / revoked links refused; signed in with another e-mail refused
- [x] Sign-up with an invitation token joins the inviting organization and creates none (OQ-055)
- [x] Password reset: one-use link valid 1 hour; using it signs out every session of that user
- [x] Mailer: SMTP from `SMTP_URL` / `MAIL_FROM`; capture transport without `SMTP_URL`; `.env.example` lists both
- [x] Tests: `tests/integration/api/invitations.test.ts`, `tests/integration/api/password-reset.test.ts`

## Notes

- 2026-12-18: split from T-030.
- 2026-12-18: OQ-061–OQ-066 added (link lifetime, who invites whom, duplicates, error codes, reset answers,
  reset routes). OQ-056 adjusted: the link is returned on create and resend, not in the list (hash only).
- Membership status `invited` stays unused: a pending invitation lives only in `invitations`.
- Better Auth stores every verification identifier hashed (`storeIdentifier: "hashed"`), OAuth state included.
- 2026-12-18 (close): built `invitations` table (migration `0007`, RLS, token hash only, app role may update
  only state, token, timestamps), admin routes (create / list / resend / revoke; owner-only invite of an
  owner), public routes (read / accept / decline) behind `app.find_invitation`, a SECURITY DEFINER lookup by
  exact hash (noted in ARCHITECTURE.md §6 next to the token resolvers), sign-up with `invitation_token`,
  password reset through Better Auth (1 hour, one use, sessions revoked), mailer (`nodemailer` SMTP or capture).
  A failed send is logged, never an error: forgot-password answers 204 either way. REST contract 1.2.
  OQ-055, OQ-056, OQ-060 – OQ-066 stay assumed (no D-number): they await PO / TL confirmation.
  Follow-ups already in the backlog: web pages for the links and the reset form (T-070), invitation admin
  screens (T-071).
