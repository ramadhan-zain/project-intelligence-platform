# GitHub integration

**Version:** 1.2 (2026-12-30) — frozen by T-040; a change is a new minor (additive) or major version.
**Changelog:** 1.2 `issues` deliveries queue an incremental sync of the repository's integrations, which reads a
GitHub Issues task source (T-096, OQ-174) · 1.1 `pull_request.edited` of a closed pull request is not consumed; git events applied (T-041, T-042,
OQ-141, OQ-142) · 1.0 intake live: signature, delivery ids and dedup, response, installation events, push-triggered
incremental sync, the reader and `GITHUB_API_URL` (T-040, T-053, OQ-138, OQ-139) · 0.2 fixtures from documented
example payloads (T-003, OQ-136) and the mock (T-045) · 0.1 consumed webhook events and mapping (FR-4.1–FR-4.5).

GitHub owns this contract; this file records what the platform consumes and how it maps. The mock in
`tools/github_mock` replays a fixture payload of each event below for dev and CI (§Fixtures).

## App

* GitHub App, installed per organization or repository (FR-4.1). Permissions (read-only): Contents,
  Metadata, Pull requests, Issues. Events: `installation`, `installation_repositories`, `create`, `push`,
  `pull_request`, `pull_request_review`, `release`, `issues`.
* Webhook URL `https://<domain>/api/webhooks/github`; secret in `GITHUB_WEBHOOK_SECRET`; App id and private
  key in `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (encrypted at rest in the DB if per-org apps are added).
* Signature `X-Hub-Signature-256` verified on the raw body before parsing (NFR-9). Dedup key
  `X-GitHub-Delivery`.
* `GITHUB_API_URL` (default `https://api.github.com`) is the REST root the worker reads; in dev and CI it is the
  mock's base URL. Without `GITHUB_APP_ID` / `GITHUB_APP_PRIVATE_KEY` the worker reads only an explicit
  `GITHUB_API_URL` (the mock checks no token); with neither, sync jobs are refused (OQ-132).

## Intake (T-040, OQ-138)

`POST /api/webhooks/github` is served when `GITHUB_WEBHOOK_SECRET` is set. Its answers are not the REST error table:

| Status | When |
|---|---|
| `401` `unauthorized` | `X-Hub-Signature-256` missing or not the HMAC of the raw body; nothing is parsed or stored |
| `400` `bad_request` | signed, but `X-GitHub-Event` / `X-GitHub-Delivery` missing, content type not `application/json`, or body not JSON |
| `202` | anything else, also when nothing in it is consumed, so GitHub does not retry: `{ delivery, event, result: "stored" \| "ignored", reason?, stored, duplicates, connected?, disconnected? }` |

* A delivery names its repository by `full_name`. Every organization that registered that repository (not removed)
  and has its GitHub integration connected (not paused) stores the mapped events, in its own tenant context; a
  repository nobody registered, or not yet connected, is `ignored`.
* Each event's `external_event_id` is the delivery id, or `<delivery>:push` and `<delivery>:commit:<sha>` for the
  events of one push, so a redelivery is a duplicate (dedup key: integration, source `github`, external id). Source
  type `git_provider`, source name `github`. Events are stored, then queued (OQ-119); a payload its v1 schema
  refuses is logged and dropped.
* Not consumed: tag `create`, tag pushes (releases come from `release.published`), `pull_request` actions other
  than those of §Mapping (e.g. `labeled`), reviews that only comment, any other event.
* Installation events need no registration of their own: `installation_repositories.added` and
  `installation.created` connect each named repository every organization registered: a `github` integration
  (hybrid, status `pending`) with `{ github: { installation_id, repository_id, account } }` as configuration,
  audited `integration.created` (system actor), and an initial sync job. A repository registered after the App was
  installed is connected by the next installation event that names it (re-add it in the App settings).
  `installation_repositories.removed` and `installation.deleted` pause the integration (records keep their
  source), audited `integration.deleted`; added again, the same integration comes back (`reconnected: true`).
* A push to the repository's default branch also queues an incremental sync of hybrid and push integrations that
  are synchronized (`active`, `error`), job id `incremental-<integration>-<after>` (T-053, OQ-139).

## Mapping (FR-4.3)

Platform events and their v1 payloads: event-envelope-contract.md §Event types (OQ-105). A change T-040 needs
is a new `schema_version`.

| GitHub event / action | Platform event | Records |
|---|---|---|
| `installation_repositories.added` | `git.repository_connected` | repository integration status → `connected`, enqueue initial sync |
| `create` (ref_type branch) | `git.branch_created` | branch; task links from branch name |
| `push` | `git.push` + `git.commit_created` per commit | commits, changed files, task links from messages; doc/task source changes → incremental sync |
| `pull_request.opened` / `edited` (open only) / `synchronize` / `reopened` | `git.pull_request` (opened / updated) | PR; task links from title / body / branch |
| `pull_request_review.submitted` (approved / changes_requested) | `git.pull_request` (approved / changes_requested) | PR review state |
| `pull_request.closed` merged=true / false | `git.pull_request` (merged / closed) | PR; merged state of linked work (FR-4.9) |
| `release.published` | `git.release` | release; released state (OQ-018) |
| `issues` (any action) | none: an incremental sync of each connected integration (job `issues-<integration>-<delivery>`) | tasks of a GitHub Issues source (`tasks.source: github_issues`), read by the sync (T-096, OQ-174) |

`installation_repositories.added` carries each repository's id and full name but no default branch: the initial
sync of the new integration reads `GET /repos/{owner}/{repo}` and records `git.repository_connected` (entity: the
default branch; external id `connected:<integration>:<installation>`) before it reads the repository. The
registered default branch stays the one the manager chose (T-122). The worker applies `git.branch_created`,
`git.push`, `git.commit_created` (T-041, OQ-141), `git.pull_request` (T-042, OQ-142) and `git.release` (T-044,
OQ-145): a release lists `/commits?sha=<tag>&since=` back to a day before the oldest sha no release holds yet and
records the known ones it reaches. Each applied branch, commit and pull request is linked to the tasks its name,
message, head branch, title or body names (T-043, OQ-101, OQ-145). `git.repository_connected` is stored with sync
result `skipped` (OQ-115).

**Reader.** The worker reads through the App's installation token (`apps/worker/src/providers/github/`): an App
JWT (RS256, 10 minutes) buys the token, kept until a minute before it expires. Endpoints: `GET /repos/{o}/{r}`,
`/branches/{b}`, `/git/trees/{sha}?recursive=1` (a truncated tree fails the sync), `/contents/{path}?ref=`,
`/commits?sha=&since=`, `/pulls?state=open`, `/compare/{base}...{head}` (unknown base, `diverged` or 300 files:
the incremental sync reads the whole tree instead).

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
  list and open pull requests are empty. `history` (T-053) gives a repository earlier commits as further folders:
  trees, contents and compare (`identical`, `ahead`, `behind`, with the changed files) know them, and any other
  commit answers 404, as GitHub does for an unknown one. No authentication is checked (the reader's token path
  has its own unit test, `tests/unit/worker/github-reader.test.ts`).
* `tests/integration/github/mock.test.ts` proves both, in CI's `integration` job;
  `tests/integration/github/webhooks.test.ts` replays every fixture through the intake and runs an initial sync
  through the reader over the mock.
