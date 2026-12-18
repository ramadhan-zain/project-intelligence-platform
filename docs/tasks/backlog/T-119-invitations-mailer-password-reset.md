# T-119 — Invitations, mailer and password reset

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** ready · **Size:** M
**Satisfies:** FR-1.2 · **Depends on:** T-030, T-027 · **Gated by:** —
**Files:** `apps/api/src/auth/`, `apps/api/src/mail/`, `packages/contracts/src/api/`, `packages/db/src/schema/`

## Goal

Organization admins invite members by e-mail link and the invitee joins that organization only (OQ-028, OQ-055); e-mails go out through SMTP or a capture transport (OQ-056); users reset a forgotten password by e-mail link (OQ-060). Routes R-02 in `docs/design/screens.md` §6.

## Acceptance

- [ ] `invitations` table, organization-scoped under RLS; token stored only as a hash (as T-027), shown once in the link; states pending / accepted / declined / revoked / expired
- [ ] Admin routes: create, list, resend, revoke; non-admins → `403 forbidden`
- [ ] Public routes: read by token, accept, decline; accepting joins the invited organization only (active membership, `email_verified` set); expired / reused / revoked links refused; signed in with another e-mail refused
- [ ] Sign-up with an invitation token joins the inviting organization and creates none (OQ-055)
- [ ] Password reset: one-use link valid 1 hour; using it signs out every session of that user
- [ ] Mailer: SMTP from `SMTP_URL` / `MAIL_FROM`; capture transport without `SMTP_URL`; `.env.example` lists both
- [ ] Tests: `tests/integration/api/invitations.test.ts`, `tests/integration/api/password-reset.test.ts`

## Notes

- 2026-12-18: split from T-030.
