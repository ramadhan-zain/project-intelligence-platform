# GitLab integration

**Version:** 1.0 (2026-12-30, T-095) · FR-4.10, FR-4.3 · decisions OQ-173

GitLab repositories (gitlab.com or a self-managed instance) sit behind the same provider boundary as GitHub: GitLab
sends webhooks when something happens, and the worker reads the repository through the REST API v4. A push, a
merge request and a release become the same platform events as their GitHub counterparts (a merge request is a
pull request numbered by its `!iid`), so tasks, links, delivery state and releases work the same. Nothing is
written to GitLab.

## Setting up (once per platform)

1. Create an access token the worker reads with: a group or project access token, or a service account's
   personal token, with the `read_api` scope (Reporter role is enough).
2. Pick a random secret token (`openssl rand -hex 32`).
3. In `.env`: `GITLAB_TOKEN`, `GITLAB_WEBHOOK_SECRET`, and for a self-managed instance
   `GITLAB_API_URL=https://<host>/api/v4`; then `docker compose -f stack.yml up -d`.

## Connecting a repository (project managers)

1. In the project's settings, *Repositories* → *Register repository*: provider *GitLab*, the path
   `group[/subgroup]/project` (or its URL) and the default branch.
2. In GitLab, the project (or its group) → *Settings* → *Webhooks* → *Add new webhook*: URL
   `https://<your domain>/api/webhooks/gitlab`, the secret token from above, triggers *Push events*, *Merge
   request events*, *Releases events*.
3. *Test* → *Push events*, or the next push: the first delivery connects the repository and starts its first
   sync. The repository shows `active` once it is done.

## What differs from GitHub

- GitLab authenticates a webhook with the secret token in `X-Gitlab-Token`; it signs nothing. Use HTTPS.
- A retried delivery keeps its `Idempotency-Key`, so it is stored once; GitLab older than 17.4 sends none, and
  `X-Gitlab-Event-UUID` is used instead.
- GitLab does not say whether a push was forced, and has no "changes requested" review.
- An approval counts once, when the merge request becomes approved (`approved`), not per approver.
- Removing the webhook sends nothing, and the consistency pull keeps reading: to stop, remove the repository in
  the project settings (its integrations are paused, its history stays).
