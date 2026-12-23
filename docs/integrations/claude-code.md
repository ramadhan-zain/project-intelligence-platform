# Claude Code hooks integration

**Version:** 1.0 (2026-12-23, T-049) · FR-8.6, FR-3.2, FR-3.6 · delivery form OQ-022

A repository's Claude Code sessions publish their activity to the platform through `pip-sync`, a small Node
CLI (`packages/cli`) that posts event envelopes (event-envelope-contract.md) to `POST /api/integrations/events`
with an integration token. The same CLI serves scripts and CI jobs.

## What is sent

Only what a command names. `pip-sync` never reads files, diffs, the transcript or the repository. The `hook`
command reads the hook event Claude Code writes on stdin and sends two names from it, the hook event
(`PostToolUse`, `Stop`, …) and the tool (`Edit`, `Bash`, …), as a `progress.published` event from
`source = { type: "agent", name: "claude-code" }`. Tool input and output, paths, the working directory and
the session id stay on the machine. Progress events are agent-generated and never authoritative (BR-012).

| Command | Event | Payload |
|---|---|---|
| `pip-sync publish-progress --summary <text> [--task <id>] [--status <status>] [--details <text>]` | `progress.published` | `{ task_external_id?, summary, status?, details? }` |
| `pip-sync update-task --task <id> --status <status>` | `task.updated` | `{ status }`, under the authority rules |
| `pip-sync publish-summary --task <id> --summary <text> [--file <path>]… [--commit <sha>]… [--pr <n>]` | `implementation.summary` | `{ task_external_id, summary, changed_files, commits, pull_request? }` |
| `pip-sync hook [--task <id>]` | `progress.published` | `{ task_external_id?, summary: "Claude Code PostToolUse: Edit" }` |

`--event-id <id>` sets the sender-unique id (a resend with the same id is stored once, FR-9.6); `--dry-run`
prints the envelope and sends nothing. A `503` or a network failure is retried 4 times with backoff
(0.5, 1, 2, 4 s); any other refusal is not. Exit code: 0 sent, 1 refused or unreachable, 64 usage — never 2, which Claude Code reads as "block".

## Setup

1. A project manager creates the repository's integration and its integration token (shown once).
2. Build and install the CLI where Claude Code runs:
   `pnpm --filter @pip/contracts --filter @pip/cli build && npm install -g ./packages/cli`
   (from a checkout of this repository), so `pip-sync` is on the `PATH`.
3. Give the session its target through the environment, never in a committed file. Either export the
   variables in the shell that starts Claude Code, or put them in `.claude/settings.local.json` (not committed):

```json
{
  "env": {
    "PIP_URL": "https://pip.example.org",
    "PIP_TOKEN": "<integration token>",
    "PIP_ORGANIZATION_ID": "<organization id>",
    "PIP_PROJECT_ID": "<project id>",
    "PIP_REPOSITORY_ID": "<repository id>",
    "PIP_TASK": "TASK-1"
  }
}
```

`PIP_TASK` names the task the session works on; change it per task, or leave it out to publish progress as
notes of the project.

4. Add the hooks to the repository's `.claude/settings.json` (safe to commit: it holds no secret):

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Edit|Write|MultiEdit",
        "hooks": [{ "type": "command", "command": "pip-sync hook", "timeout": 30 }]
      }
    ],
    "Stop": [
      {
        "hooks": [{ "type": "command", "command": "pip-sync hook", "timeout": 30 }]
      }
    ]
  }
}
```

A failed delivery prints a line on stderr and never blocks the session (exit code 1 or 64, never 2).

## Check it

`pip-sync publish-progress --summary "pip-sync connected" --dry-run` prints the envelope it would send;
without `--dry-run` it answers `progress.published <event id>: accepted`. The event shows in the project's
activity once its processor lands (T-065); until then it is stored with the sync result `skipped`.

Tests: `tests/unit/cli/pip-sync.test.ts` (envelopes, retries, what a hook sends, the snippets above),
`tests/integration/cli/publish.test.ts` (the CLI as a process against the intake over PostgreSQL).
