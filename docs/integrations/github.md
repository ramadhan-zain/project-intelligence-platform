# GitHub integration

**Version:** 1.0 (2026-12-25, T-040, T-053) · FR-4.1–FR-4.3, FR-3.8, FR-3.16 · contract
[`fsd/github-integration.md`](../fsd/github-integration.md)

The platform reads GitHub repositories through a GitHub App: GitHub sends webhooks when something happens, and
the platform reads the repository's files through the App's installation token. Nothing is written to GitHub:
every permission is read-only.

## Setting up the App (once per platform)

The operator does this when deploying (`DEPLOYMENT.md` §5).

1. GitHub → Settings → Developer settings → GitHub Apps → *New GitHub App*.
2. Webhook URL `https://<your domain>/api/webhooks/github`, content type `application/json`, a random secret
   (`openssl rand -hex 32`) as *Webhook secret*.
3. Repository permissions, all read-only: Contents, Metadata, Pull requests, Issues.
4. Subscribe to events: Create, Push, Pull request, Pull request review, Release, Issues (installation events
   arrive without subscribing; Issues only matters for repositories whose tasks are their issues).
5. Generate a private key. Put the App id, the private key (newlines as `\n`) and the webhook secret in `.env` as
   `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, then `docker compose -f stack.yml up -d`.

## Connecting a repository (project managers)

1. In the project's settings, *Repositories* → *Register repository*: `owner/name` and the default branch to
   follow.
2. Install the App on that repository (App page → *Install*, or *Configure* to add it to an existing
   installation). GitHub tells the platform, which connects the repository and starts its first sync: tasks,
   documents, decisions, the last 30 days of commits and the open pull requests.
3. The repository shows `active` with a last-synced time once the first sync is done; *Sync status* shows the
   runs and anything the sync could not read.

Registered after the App was already installed on it? Remove the repository from the installation and add it
again, so GitHub sends the event that connects it.

## What keeps it up to date

* **Webhooks.** Branches created, pushes and their commits, pull requests (opened, updated, approved, changes
  requested, merged, closed) and published releases arrive as platform events and appear on the project's
  activity timeline. A delivery GitHub sends again is stored once.
* **Pushes to the default branch** start an incremental sync: only the files that changed since the last sync are
  read again (the task file only when it changed).
* **Every 6 hours** a consistency pull checks each repository and applies anything a missed webhook would have
  brought. *Full resync* in *Sync status* reads everything again at once.

Removing the App from a repository pauses its integration: what was synchronized stays, nothing new arrives.
Removing the repository from the project (*Remove*) does the same and hides it from the list.

## Troubleshooting

| What you see | Why, and what to do |
|---|---|
| Repository stays `pending` | The App is not installed on it, or was installed before you registered it: add it to the installation again |
| A webhook in the App's *Advanced* tab answered `401` | The webhook secret in the App and `GITHUB_WEBHOOK_SECRET` differ |
| `400` "content type" | Set the App's webhook content type to `application/json` |
| Sync status `down`, "no repository reader" | The worker has no `GITHUB_APP_ID` / `GITHUB_APP_PRIVATE_KEY` |
| A change is missing | It arrives within 6 hours; *Full resync* reads it now |
