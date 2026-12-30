# T-128 — Linear and Jira webhooks

**Phase:** 5 — Integrations · **Release:** R5 · **Status:** ready · **Size:** M
**Satisfies:** FR-13.1, FR-3.16 · **Depends on:** T-124 · **Gated by:** —
**Files:** `apps/api/src/routes/webhook-intake.ts`, `packages/db/src/task-trackers.ts`

## Goal

A change at Linear or Jira reaches the platform within a minute instead of at the next push or the 6-hourly
consistency pull (OQ-188): a signed webhook from the tracker queues an incremental sync of every repository of the
project whose task source it is, as the GitHub `issues` webhook does (OQ-174).

## Acceptance

- [ ] Linear webhook (HMAC `Linear-Signature` with a per-project secret) queues the incremental syncs, once per delivery
- [ ] Jira webhook (secret in the registered URL or JWT) queues the incremental syncs, once per delivery
- [ ] An unsigned or wrongly signed delivery is refused and queues nothing
- [ ] Tests: `tests/integration/adapters/linear.test.ts`, `tests/integration/adapters/jira.test.ts`

## Notes

- 2026-12-30: created by T-124 close. How the webhook secret is stored and shown once is to be settled (new OQ).
