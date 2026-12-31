# T-128 — Linear and Jira webhooks

**Phase:** 5 — Integrations · **Release:** R5 · **Status:** done 2026-12-30 · **Size:** M
**Satisfies:** FR-13.1, FR-3.16 · **Depends on:** T-124 · **Gated by:** —
**Files:** `apps/api/src/routes/webhook-intake.ts`, `packages/db/src/task-trackers.ts`

## Goal

A change at Linear or Jira reaches the platform within a minute instead of at the next push or the 6-hourly
consistency pull (OQ-188): a signed webhook from the tracker queues an incremental sync of every repository of the
project whose task source it is, as the GitHub `issues` webhook does (OQ-174).

## Acceptance

- [x] Linear webhook (HMAC `Linear-Signature` with a per-project secret) queues the incremental syncs, once per delivery
- [x] Jira webhook (HMAC `X-Hub-Signature` with a per-project secret; see OQ-189 for why not a URL secret or JWT) queues the incremental syncs, once per delivery
- [x] An unsigned or wrongly signed delivery is refused and queues nothing
- [x] Tests: `tests/integration/adapters/linear.test.ts`, `tests/integration/adapters/jira.test.ts`

## Notes

- 2026-12-30: created by T-124 close. How the webhook secret is stored and shown once is to be settled (new OQ).
- 2026-12-30: closed. OQ-189 (assumed): HMAC-SHA256 with a per-project, per-tracker signing secret pasted by a
  manager (Linear makes it, Jira takes the admin's), stored encrypted on `task_trackers` (migration 0036, rotated
  by `make db-rotate-secrets`), routes `PUT`/`DELETE …/task-trackers/:provider/webhook` (REST 1.33, audited
  `task_tracker.webhook_set` / `.webhook_removed`). Jira uses its admin-webhook `X-Hub-Signature` instead of the
  acceptance's "secret in the URL or JWT": the API logs request URLs, and Jira sends a JWT only to Connect apps.
  Intake `apps/api/src/routes/webhooks-trackers.ts`: `401` alike for unsigned, wrong, stale (Linear, > 1 min), unknown
  project or no secret; issue events queue `<provider>-<integration>-<delivery>` incremental jobs for the project's
  active/error integrations whose `configuration.task_source` is the provider. The payload's team/project key is
  not checked (the sync reads the tracker). No integration test runs the rotation (none does for tracker tokens
  either: rotating crosses organizations in the shared test database). Integration 771/771.
