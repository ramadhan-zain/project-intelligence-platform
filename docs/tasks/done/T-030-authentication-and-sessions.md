# T-030 — Authentication and sessions

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** done 2026-12-18 — D-009 · **Size:** M
**Satisfies:** FR-1.2 · **Depends on:** T-021 · **Gated by:** —
**Files:** `apps/api/src/auth/`, `packages/contracts/src/api/`, `packages/db/src/schema/`

## Goal

Users sign up and sign in (email + password, GitHub OAuth) with database sessions; a sign-up without an invitation creates an organization (OQ-002, OQ-028, OQ-055). Auth routes follow the REST contract (OQ-057); cookie, lifetime and rate limit per OQ-058; GitHub account linking per OQ-059. Invitations, the mailer and password reset are T-119.

## Acceptance

- [x] Sign-up creates user + organization + owner membership in one transaction
- [x] Sign-in with e-mail + password and with GitHub; wrong credentials → `401 invalid_credentials`, taken e-mail → `email_taken`, over the limit → `429 rate_limited`
- [x] `GET /api/auth/session` returns the user and their memberships (R-01); no session → `401 unauthorized`
- [x] Session cookie httpOnly, secure in production; sign-out invalidates the session row
- [x] Tests: `tests/integration/api/auth.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: split — invitations, mailer and password reset moved to T-119; OQ-055–OQ-060 added.
- 2026-12-18: Better Auth 1.7.30 (needs Node ^22.12 / ^24; local Node 23.7 fails its engines check — run with
  22.21.1 until T-118 pins it). Password sign-up is ours (`signUpWithOrganization`, one transaction under the new
  organization's RLS context), then Better Auth signs in; its own sign-up endpoint is disabled.
- GitHub sign-up: Better Auth creates user + account in its transaction, an after-commit hook then creates the
  organization in a second one. If that second step fails the user exists without an organization (shown the
  "no organization" page, F-1); password sign-up has no such gap.
- Session tokens sit in `sessions.token` as Better Auth stores them (plain random value; the cookie adds an HMAC
  signature). Hashing them would need a custom adapter wrapper — not done here.
- `withUser` (packages/db) runs as a user before an organization is chosen; R-01 "last used org / project" is not
  stored server-side (T-070 can keep it client-side).
- 2026-12-18: closed. Built: contract routes sign-up / sign-in / sign-in/github / sign-out / session, migration
  `0006_auth` (sessions, accounts, verifications, auth_rate_limits — global tables, no RLS), own fixed-window
  rate limit in PostgreSQL (10/min per route and client address), cookie `pip_session` (7 days, refreshed
  daily, `__Secure-` in production), `req.principal` set for `auth: "member"` routes. OQ-057 → D-009.
  Password users cannot link GitHub in R1 (no e-mail verification, OQ-059/OQ-060). Follow-ups: T-119
  (invitations, mailer, password reset); T-118 pins Node; hashing session tokens left open (no task yet).
  Checks: lint clean, 218 unit, 202 integration, trace 189/189.
