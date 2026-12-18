# T-070 — Web shell auth layout sse

**Phase:** 8 — UI · **Release:** R1 · **Status:** blocked (by T-038, T-119) · **Size:** M
**Satisfies:** FR-9.13 · **Depends on:** T-030, T-038, T-012, T-119 · **Gated by:** —
**Files:** `apps/web/src/app/`, `apps/web/src/lib/`

## Goal

The web app has sign-in / sign-up / invitation pages, an organization and project switcher, the shell layout (Tailwind + shadcn/ui), the typed API client and one SSE hook that refreshes data on changes.

## Acceptance

- [ ] Sign-in → project list → project page works against the dev stack
- [ ] SSE change refreshes the visible list without reload
- [ ] No database credentials or server secrets in the web bundle
- [ ] Tests: `apps/web/tests/shell.test.tsx`, Playwright smoke `tests/e2e/shell.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-17: design (T-069): [S-01 shell](../../design/wireframes/01-shell.html), [S-02 sign-in](../../design/wireframes/02-sign-in.html), [S-03 invitation](../../design/wireframes/03-invitation.html); flows F-1, F-2, tokens and components in [screens.md](../../design/screens.md) §3–§4; REST needs R-01, R-02, R-26.
- 2026-12-18: T-119 e-mails links to web pages this task serves: `/invitations/<token>` (S-03, calls R-02 public
  routes) and `/reset-password?token=…` (calls `POST /api/auth/password/reset`); S-02's "forgot password" calls
  `POST /api/auth/password/forgot` (OQ-066).
