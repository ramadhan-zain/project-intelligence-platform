# T-075 — Activity timeline screen

**Phase:** 8 — UI · **Release:** R1 · **Status:** done 2026-12-19 · **Size:** S
**Satisfies:** FR-1.8 · **Depends on:** T-070, T-036 · **Gated by:** —
**Files:** `apps/web/src/app/(project)/activity/`

## Goal

The project timeline screen lists events with filters and live updates.

## Acceptance

- [x] New event appears live via SSE
- [x] Filters match the API's
- [x] Tests: `tests/e2e/activity.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-17: design (T-069): [S-11 activity](../../design/wireframes/11-activity.html); [screens.md](../../design/screens.md) S-11; REST need R-25.
- 2026-12-19: done. `/:orgSlug/p/:projectId/activity` (S-11): newest first, grouped by day, 50 a page with "Load
  older" (API keyset cursor); filters repository, entity type, source type, from / to (whole days, UTC, sent as
  the API's inclusive bounds), kept in the query string. Each row: time, event type, entity type and reference
  (title, else external id), source badge, repository, actor, summary, sync result (managers; the API leaves it
  out for others), "Copy event id" for managers. Live: any change on the project's stream raises "n new events ·
  Show" (the shell's stream now also fires a `pip:project-change` window event); the list does not move until Show.
  Entity links wait for the task and document screens (T-073, T-074). Test `tests/e2e/activity.spec.ts`: since
  nothing writes events before intake (T-037), it inserts one as the owner role (`make test-e2e` loads
  `infra/.env`), then a task change raises the banner. Passed against `make dev-up`.
