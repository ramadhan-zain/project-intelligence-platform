# T-095 — Gitlab provider adapter

**Phase:** 5 — Integrations · **Release:** R5 · **Status:** done 2026-12-30 · **Size:** L
**Satisfies:** FR-4.10 · **Depends on:** T-040, T-051 · **Gated by:** —
**Files:** `apps/api/src/routes/webhooks-gitlab.ts`, `apps/worker/src/providers/gitlab/`

## Goal

GitLab webhooks and API are integrated behind the same provider boundary as GitHub, with a mock and fixtures.

## Acceptance

- [x] GitLab push / MR fixtures produce the same platform events as GitHub equivalents
- [x] No GitLab-specific code outside the provider module
- [x] Tests: `tests/integration/gitlab/webhooks.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-30: done (OQ-173). API: `apps/api/src/providers/gitlab/` (pure mapping, token check) and the route
  `apps/api/src/routes/webhooks-gitlab.ts`; storing and enqueueing moved out of the GitHub route into the
  provider-neutral `routes/webhook-intake.ts` (with `providers/mapped-event.ts`), used by both. Worker:
  `apps/worker/src/providers/gitlab/` (REST v4 reader) and `readerByProvider` in `sync/reader.ts`;
  `git.repository_connected` is recorded for any provider integration. DB: provider `gitlab` and
  `app.find_provider_repositories` (migration 0032), `findProviderRepositories` / `connectProviderIntegration`
  (`packages/db/src/git-providers.ts`, the GitHub connect now uses it). Fixtures `tests/fixtures/gitlab/` mirror
  the GitHub mock's; the GitLab API double is in the test. Web: provider choice on *Register repository*.
  Repository short names are the last path segment everywhere (the same for GitHub). Setup:
  `docs/integrations/gitlab.md`; env `GITLAB_WEBHOOK_SECRET`, `GITLAB_TOKEN`, `GITLAB_API_URL`.
