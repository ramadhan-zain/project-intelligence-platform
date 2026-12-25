# T-045 — Github mock

**Phase:** 5 — Integrations · **Release:** R2 · **Status:** done 2026-12-23 · **Size:** S
**Satisfies:** tooling · **Depends on:** T-003 · **Gated by:** —
**Files:** `tools/github_mock/`

## Goal

A local GitHub mock replays recorded webhook fixtures with valid signatures to the API and serves the few GitHub REST endpoints the worker reads (contents, compare), for dev and CI.

## Acceptance

- [x] `make mock-github-push` (and one target per fixture) posts a signed fixture
- [x] Contents endpoint serves files from `tests/fixtures/repos/*`
- [x] Used by integration tests in CI; no network to github.com needed
- [x] Tests: `tests/integration/github/mock.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-23: from T-052: `tests/integration/worker/initial-sync.test.ts` reads the fixtures through `folderReader`;
  once the mock serves them, add a run through the GitHub reader against it (OQ-126).
- 2026-12-23: from T-003: replays `tools/github_mock/fixtures/*.json`; event, action and delivery per fixture are in
  `fixtures/manifest.json` (D-010).
- 2026-12-23: done. `tools/github_mock/src/webhook.ts` (`sendFixture`, `replayAll`, `sign`) behind `send.ts`
  (`--all` replays); `server.ts` (`createGithubMock`, `sampleRepositories`) behind `serve.ts`. Make targets
  `mock-github-%` (one per fixture; `mock-github-ping` still works), `mock-github-replay`, `mock-github-serve`.
  Each sample repository is one commit on `main` with the folder reader's head sha and Git blob ids, so the test
  cross-checks the mock against `folderReader`. No history: commits and open pull requests are empty, compare
  knows only the head. Documented in `github-integration.md` §Mock. No OQ settled.
  Follow-ups: T-040 runs its GitHub reader against the mock (OQ-126 note above); T-053 extends compare when it
  needs two commits.
