# T-070 — Web shell auth layout sse

**Phase:** 8 — UI · **Release:** R1 · **Status:** done 2026-12-19 · **Size:** M
**Satisfies:** FR-9.13 · **Depends on:** T-030, T-038, T-012, T-119 · **Gated by:** —
**Files:** `apps/web/src/app/`, `apps/web/src/lib/`

## Goal

The web app has sign-in / sign-up / invitation pages, an organization and project switcher, the shell layout (Tailwind + shadcn/ui), the typed API client and one SSE hook that refreshes data on changes.

## Acceptance

- [x] Sign-in → project list → project page works against the dev stack
- [x] SSE change refreshes the visible list without reload
- [x] No database credentials or server secrets in the web bundle
- [x] Tests: `apps/web/tests/shell.test.tsx`, Playwright smoke `tests/e2e/shell.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-17: design (T-069): [S-01 shell](../../design/wireframes/01-shell.html), [S-02 sign-in](../../design/wireframes/02-sign-in.html), [S-03 invitation](../../design/wireframes/03-invitation.html); flows F-1, F-2, tokens and components in [screens.md](../../design/screens.md) §3–§4; REST needs R-01, R-02, R-26.
- 2026-12-18: T-119 e-mails links to web pages this task serves: `/invitations/<token>` (S-03, calls R-02 public
  routes) and `/reset-password?token=…` (calls `POST /api/auth/password/reset`); S-02's "forgot password" calls
  `POST /api/auth/password/forgot` (OQ-066).
- 2026-12-19: done. Next.js app with Tailwind v4 (`globals.css` maps the screens.md §3 tokens), shadcn/ui-style
  components on `radix-ui` (button, input, label, card, alert, badge, skeleton, dropdown menu), IBM Plex via
  `next/font`, TanStack Query. Pages: `/sign-in`, `/sign-up`, `/forgot-password`, `/reset-password`,
  `/invitations/:token` (F-2: accept, decline, sign up inline, wrong-account notice), `/` (last used or first
  organization, else the no-organization state), `/:orgSlug` (minimal project list; S-05 filters are T-072),
  `/:orgSlug/p/:projectId/overview` (figures and latest tasks; the full S-12 is T-077). Shell (S-01): sidebar
  with organization / project switcher, project views (later views listed, not linked yet), breadcrumb, live
  state, user menu. `useProjectChanges` opens one `EventSource` per open project and invalidates every query under
  `["project", id]` on any change type, so visible data refreshes without reload. The browser calls the API on its
  own origin (Caddy in Docker; `next dev` rewrites `/api/*` to `API_ORIGIN`). `next build` runs
  `scripts/check-bundle.mjs`: no database URL, server secret name or server secret value in `.next/static`.
  Tests: `apps/web/tests/shell.test.tsx` (sign-in errors and `next`, switcher, SSE refresh; run by `pnpm test`),
  Playwright `tests/e2e/shell.spec.ts` (sign up → project list → project page, a task created elsewhere appears
  live, sign out, sign back in through `?next=`), run in CI's `images` job against the stack; passed locally
  against `make dev-up`. jsdom pinned to 29 (30+ needs Node 22.22, CI pins 22.21).
