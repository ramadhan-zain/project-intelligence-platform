# Linear and Jira as task sources

**Version:** 1.0 (2026-12-30, T-124) · FR-13.1, FR-3.10 · decision OQ-188

A repository can take its tasks from a Linear team or a Jira project instead of a Markdown file or its GitHub
issues. The tasks still belong to the repository: `Fixes ENG-12` in one of its commits or pull requests links to
the Linear issue `ENG-12` (T-043). Tasks are owned by the tracker: change them there.

## 1. Set the project's credentials (project managers)

One set per tracker per project, through the API; the token is stored encrypted and never shown again, and the
operator must have set `SECRETS_ENCRYPTION_KEY` for the API and the worker.

- **Linear:** *Settings* → *Security & access* → *Personal API keys* → *New key* (read access is enough). Then
  `PUT /api/projects/<project id>/task-trackers/linear` with `{ "token": "<API key>" }`.
- **Jira:** an API token of an account that can browse the project (*Atlassian account* → *Security* → *API
  tokens*). Then `PUT /api/projects/<project id>/task-trackers/jira` with
  `{ "site": "https://acme.atlassian.net", "email": "bot@acme.com", "token": "…" }`. The token is only ever sent to
  that site.

`GET /api/projects/<project id>/task-trackers` lists what is set (without tokens); `DELETE …/task-trackers/<provider>`
removes it. Setting, replacing and removing are audited.

## 2. Name the source in `.project-sync.yaml`

```yaml
tasks:
  source: linear        # or jira
  linear:
    team: ENG           # the team key; for Jira: jira: { project: SHOP }
  mapping:
    status:             # optional: status name → canonical status
      In Review: in_review
```

## Status

A status name the mapping lists takes its value; a name that is a canonical status (`In Progress`, `Blocked`) needs
no mapping; any other takes the default of its kind. The name is kept as the task's original status.

| Linear state type | Jira status category | Canonical status |
|---|---|---|
| `triage`, `backlog` | — | `backlog` |
| `unstarted` | `new` (To Do) | `todo` |
| `started` | `indeterminate` (In Progress) | `in_progress` |
| `completed` | `done` | `done` |
| `canceled` | — | `cancelled` |

## What is read

Title, description (Jira's as plain text), priority (Linear 1–4; Jira Highest → urgent, High, Medium, Low and
Lowest → low), labels, assignee (Linear email, Jira account id), parent issue and the issue URL; a `bug` label or
Jira issue type *Bug* makes a bug. Every sync of the repository reads the whole team or project: on a push, on the
6-hourly consistency pull, and on an incremental sync even when no commit moved. An issue gone from the tracker
(deleted, archived, moved) is cancelled on the next incremental or full sync, its history kept. Without
credentials, or when the tracker cannot be read, the sync run says so and nothing is removed.
