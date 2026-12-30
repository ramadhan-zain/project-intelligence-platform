# T-086 — Notifications

**Phase:** 6 — Workers / background · **Release:** R4 · **Status:** done 2026-12-30 · **Size:** L
**Satisfies:** FR-12.1, FR-12.2 · **Depends on:** T-051, T-038 · **Gated by:** —
**Files:** `apps/worker/src/jobs/notifications.ts`, `apps/web/src/app/(me)/notifications/`

## Goal

Users get in-app notifications (OQ-026) for the FR-12.1 events, configurable per user and project.

## Acceptance

- [x] Each FR-12.1 event type produces a notification for the right recipients only
- [x] Muting a project stops its notifications
- [x] Tests: `tests/integration/worker/notifications.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-30: done. Recipients per OQ-150; how they are derived, author and approver gaps, history: OQ-170;
  settings: OQ-171; cadence and delivery: OQ-172 (polled every 30 s, not SSE, the stream being per project).
  Tables `notifications`, `notification_preferences`, `notification_cursors` (migration 0031);
  `packages/db/src/notifications.ts`; job `apps/worker/src/jobs/notifications.ts` every minute; routes
  `apps/api/src/routes/notifications.ts` (REST contract 1.27); web `/notifications` and the bell in the top bar
  (`apps/web/src/components/notifications/notifications.tsx`). Email is still out of R4 (OQ-026).
