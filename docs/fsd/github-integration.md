# GitHub integration

**Version:** 0.2 draft (2026-12-23) — to be frozen as 1.0 by T-040.
**Changelog:** 0.2 fixtures from documented example payloads (T-003, OQ-136) and the mock (T-045) · 0.1 consumed webhook events and
mapping (FR-4.1–FR-4.5).

GitHub owns this contract; this file records what the platform consumes and how it maps. The mock in
`tools/github_mock` replays a fixture payload of each event below for dev and CI (§Fixtures).

## App

* GitHub App, installed per organization or repository (FR-4.1). Permissions (read-only): Contents,
  Metadata, Pull requests, Issues. Events: `installation`, `installation_repositories`, `create`, `push`,
  `pull_request`, `pull_request_review`, `release`.
* Webhook URL `https://<domain>/api/webhooks/github`; secret in `GITHUB_WEBHOOK_SECRET`; App id and private
  key in `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (encrypted at rest in the DB if per-org apps are added).
* Signature `X-Hub-Signature-256` verified on the raw body before parsing (NFR-9). Dedup key
  `X-GitHub-Delivery`.

## Mapping (FR-4.3)

Platform events and their v1 payloads: event-envelope-contract.md §Event types (OQ-105). A change T-040 needs
is a new `schema_version`.

| GitHub event / action | Platform event | Records |
|---|---|---|
| `installation_repositories.added` | `git.repository_connected` | repository integration status → `connected`, enqueue initial sync |
| `create` (ref_type branch) | `git.branch_created` | branch; task links from branch name |
| `push` | `git.push` + `git.commit_created` per commit | commits, changed files, task links from messages; doc/task source changes → incremental sync |
| `pull_request.opened` / `edited` / `synchronize` | `git.pull_request` (opened / updated) | PR; task links from title / body / branch |
| `pull_request_review.submitted` (approved / changes_requested) | `git.pull_request` (approved / changes_requested) | PR review state |
| `pull_request.closed` merged=true / false | `git.pull_request` (merged / closed) | PR; merged state of linked work (FR-4.9) |
| `release.published` | `git.release` | release; released state (OQ-018) |

`installation_repositories.added` carries each repository's id and full name but no default branch: T-040 reads
`default_branch` from the REST API (`GET /repos/{owner}/{repo}`) before emitting `git.repository_connected`.

## Fixtures (T-003, OQ-136)

`tools/github_mock/fixtures/` holds one payload per event and action of §Mapping (`edited` and `installation`
excepted), built from the payload examples of [octokit/webhooks](https://github.com/octokit/webhooks) (MIT; real
deliveries kept in step with GitHub's webhook schemas). GitHub's own docs pages list the fields without full
examples. No test GitHub App was used.

* Each file is the raw request body, so a signature over the file is the signature GitHub would send.
* `manifest.json` lists every file with its `X-GitHub-Event`, action, a fixed `X-GitHub-Delivery`, the sample
  repository, the example it came from (pinned to a commit) and what was adjusted.
* Adjusted to tell one story on the sample repositories of `tests/fixtures/repos` (T-006): organization
  `pip-sample`, users `sample-dev` and `sample-reviewer` (a second account: GitHub refuses a review of one's own
  pull request), `example.com` addresses. On `repo-a`, branch `feature/TASK-3-audit-log-export` gets two commits,
  pull request #7, a third commit, an approval, a merge and release `v1.0.0`. On `repo-b`, pull request #3 for
  `WEB-13` gets changes requested and is closed without merging.
* `tests/contract/github-fixtures.test.ts` checks that the manifest and the files agree, that the data is
  placeholder only, and that each fixture carries the fields §Mapping reads.

**Replacing a fixture with a real recording.** When a documented shape proves wrong, and before T-040 is verified
against GitHub: create a test App with §App's permissions and events, put `GITHUB_APP_ID`,
`GITHUB_APP_PRIVATE_KEY` and `GITHUB_WEBHOOK_SECRET` in `infra/.env`, trigger the event, and fetch the delivery
with an App JWT (`GET /app/hook/deliveries`, then `GET /app/hook/deliveries/{id}`). Replace names, ids and
addresses with the sample ones above, overwrite the file, set the manifest entry's `source` to `recorded
<date>`, and run `make test`.

## Mock (T-045)

`tools/github_mock` stands in for GitHub in dev and CI; nothing reaches github.com.

* **Webhooks.** `make mock-github-<fixture>` (e.g. `mock-github-push`, `mock-github-pull_request.opened`) posts one
  fixture, signed with `GITHUB_WEBHOOK_SECRET`, with its manifest event and a fresh delivery id, to `WEBHOOK_URL`
  (default `http://localhost:8088/api/webhooks/github`). `make mock-github-replay` posts every fixture but `ping`
  in manifest order. Tests call `sendFixture` / `replayAll` (`src/webhook.ts`) and may pass the manifest's
  delivery id to assert dedup.
* **REST.** `make mock-github-serve` (port `GITHUB_MOCK_PORT`, default 8090; tests: `createGithubMock`, port 0)
  serves `pip-sample/repo-a` and `pip-sample/repo-b` from `tests/fixtures/repos`, each as one commit on `main`:
  `GET /repos/{o}/{r}`, `/branches/{branch}`, `/commits/{ref}`, `/commits?sha=`, `/git/trees/{sha}?recursive=1`,
  `/contents/{path}?ref=`, `/compare/{base}...{head}`, `/pulls?state=open`. Head commit and blob ids are the
  worker folder reader's (Git blob ids), so both readers see the same tree. The folder has no history: the commit
  list and open pull requests are empty, compare knows only the head (`identical`) and answers 404 for any other
  commit, as GitHub does for an unknown one. No authentication is checked. A change T-053 needs from compare
  (two commits) is a mock extension there.
* `tests/integration/github/mock.test.ts` proves both, in CI's `integration` job.
