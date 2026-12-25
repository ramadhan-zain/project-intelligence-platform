# T-040 — Github app webhook intake

**Phase:** 5 — Integrations · **Release:** R2 · **Status:** done 2026-12-25 · **Size:** M
**Satisfies:** FR-4.1, FR-4.2, FR-4.3, NFR-9 · **Depends on:** T-024, T-045 · **Gated by:** —
**Files:** `apps/api/src/routes/webhooks-github.ts`, `docs/fsd/github-integration.md`

## Goal

GitHub App webhooks are received, signature-verified on the raw body, deduplicated by delivery id, mapped to platform events and enqueued; installation events connect repositories.

## Acceptance

- [x] Bad / missing signature → 401 before JSON parsing
- [x] Redelivered `X-GitHub-Delivery` stored once
- [x] Integration create and delete (installation events) audited: actions added to `AUDIT_ACTIONS`, a test asserts each row (OQ-030, OQ-080)
- [x] Every event in the mapping table produces the listed platform event (mock fixtures)
- [x] GitHub integration doc frozen at 1.0 (T-040)
- [x] Tests: `tests/integration/github/webhooks.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-11-30: one `push` delivery maps to `git.push` plus a `git.commit_created` per commit, so a bare `X-GitHub-Delivery` as `external_event_id` would drop the siblings as duplicates (T-024 unique key); add a per-event suffix.
- 2026-12-18: from T-116: also write the user guide `docs/integrations/github.md` (setting up the GitHub App for a repository, the webhooks it consumes, what syncs) and link it from `docs/README.md` (NFR-16, OQ-033).
- 2026-12-23: from T-052: add the GitHub `RepositoryReader` (`apps/worker/src/sync/reader.ts`) over the installation
  token and pass it to `createSyncJobHandler` in `apps/worker/src/index.ts` (today it refuses every provider); on
  `installation_repositories.added`, enqueue `{ kind: "initial", integration_id }` on the `sync` queue (OQ-129).
- 2026-12-23: from T-003 (D-010): `installation_repositories.added` carries no default branch, read it from
  `GET /repos/{owner}/{repo}`; before verifying against GitHub, replace the fixtures with recordings from a real
  test App (`github-integration.md` §Fixtures).
- 2026-12-23: from T-045: test the GitHub reader against `createGithubMock` (`tools/github_mock/src/server.ts`,
  base URL as the API root) and add a run of `tests/integration/worker/initial-sync.test.ts` through it (OQ-126);
  the mock serves `GET /repos/{o}/{r}` with `default_branch` for `git.repository_connected`. Replay deliveries
  with `sendFixture` / `replayAll` (`src/webhook.ts`); the mock checks no auth, so the token path needs its own test.
- 2026-12-25: `apps/api/src/routes/webhooks-github.ts` (served with `GITHUB_WEBHOOK_SECRET`), mapping and signature in
  `apps/api/src/providers/github/`; cross-organization lookup `app.find_github_repositories` (migration 0020);
  connect / pause in `packages/db/src/github.ts`, audited `integration.created` / `integration.deleted` (added to
  `AUDIT_ACTIONS` and `audit.test.ts`). Installation events queue `{ kind: "initial" }` (OQ-129). The GitHub reader is
  `apps/worker/src/providers/github/` (App JWT → installation token, `GITHUB_API_URL`), wired in `apps/worker/src/index.ts`;
  the initial sync of a `github` integration records `git.repository_connected` after `GET /repos/{o}/{r}` (OQ-138).
  Token path: `tests/unit/worker/github-reader.test.ts`; the initial sync through the reader over the mock runs in
  `webhooks.test.ts`. User guide `docs/integrations/github.md`, linked from `docs/README.md`. Fixtures are still the
  documented examples: replacing them with recordings needs a real test App (github-integration.md §Fixtures).
