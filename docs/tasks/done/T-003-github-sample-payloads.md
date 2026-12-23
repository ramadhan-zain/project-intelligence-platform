# T-003 — GitHub sample payloads

**Phase:** 0 — Unblock · **Release:** R2 · **Status:** done 2026-12-23 — D-010 · **Size:** S
**Satisfies:** tooling · **Depends on:** — · **Gated by:** — (OQ-136 → D-010)
**Files:** `tools/github_mock/fixtures/`, `tests/contract/github-fixtures.test.ts`, `docs/fsd/github-integration.md`

## Goal

One webhook payload per consumed GitHub event, built from GitHub's documented example payloads, is stored as a
fixture for the mock (T-045) and the tests. No test organization or GitHub App is needed (OQ-136); a recording
from a real test App can replace a fixture later if the documented shape proves wrong.

## Acceptance

- [x] Fixtures for `installation_repositories` (added), `create` (branch), `push`, `pull_request` (opened,
      synchronize, closed merged, closed unmerged), `pull_request_review` (submitted: approved,
      changes_requested), `release` (published), each from GitHub's documented example payload for that
      event and action
- [x] Each fixture records its source (docs page and event / action) and the headers the mock sends
      (`X-GitHub-Event`, `X-GitHub-Delivery`, action); names, ids and branch names adjusted so the set tells one
      consistent story on the two sample repositories (T-006), with task ids in a branch name and a commit message
- [x] No real tokens, emails or personal data; placeholder logins and `example.com` addresses only
- [x] `github-integration.md` notes that fixtures come from documented examples (OQ-136) and how to replace one
      with a real recording
- [x] Tests: `tests/contract/github-fixtures.test.ts` loads every fixture and checks the fields the mapping
      table of `github-integration.md` reads are present

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-23: rescoped to GitHub's documented example payloads instead of a test GitHub App and recorded
  deliveries (OQ-136). A real test App (organization, App with the permissions and events of
  `github-integration.md`, secrets in `infra/.env`) is deferred until a documented payload proves unsuitable,
  at the latest before T-040 is verified against GitHub.
- 2026-12-23: GitHub's docs pages list webhook fields without full JSON examples, so the "documented examples"
  are the payload examples of octokit/webhooks (MIT, real deliveries kept in step with GitHub's webhook schemas),
  pinned in `manifest.json` to commit `aa80c24`. Four needed more than renaming: `create` (tag → branch), `push`
  (no commits → two), `pull_request_review` (commented → approved / changes_requested) and `release` (no
  `installation`).
- 2026-12-23: fixture files stay raw request bodies (the signature covers the file), so event, action and
  delivery live in `fixtures/manifest.json`; `send.ts` takes the event from it.
- 2026-12-23: found for T-040: `installation_repositories.added` carries no default branch; T-040 reads it from the
  REST API (noted in `github-integration.md`).
- 2026-12-23: `tests/unit/guards/no-secrets.test.ts` exempts `*_url` names (GitHub's `keys_url`,
  `access_tokens_url`); credentials inside a URL are still caught.
- 2026-12-23: closed. Built 10 fixtures, `fixtures/manifest.json` and `tests/contract/github-fixtures.test.ts`
  (41 cases); OQ-136 settled as D-010. Follow-ups: T-045 is unblocked and replays the fixtures; T-040 reads the
  default branch from the REST API and swaps in a real recording before it is verified against GitHub (D-010).

