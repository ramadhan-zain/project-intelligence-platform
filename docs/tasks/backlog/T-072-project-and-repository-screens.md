# T-072 — Project and repository screens

**Phase:** 8 — UI · **Release:** R1 · **Status:** ready · **Size:** M
**Satisfies:** FR-1.3, FR-1.6, FR-3.19 · **Depends on:** T-070, T-033, T-054 · **Gated by:** —
**Files:** `apps/web/src/app/(project)/settings/`

## Goal

Managers create projects, manage members, register repositories and see each integration's health and diagnostics, and trigger full resync.

## Acceptance

- [ ] Two repositories registered on one project from the UI
- [ ] Integration health and last errors visible; resync button audited
- [ ] Tests: `tests/e2e/project-settings.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-17: design (T-069): [S-05 projects](../../design/wireframes/05-projects.html), [S-06 project settings](../../design/wireframes/06-project-settings.html), [S-07 repositories](../../design/wireframes/07-repositories.html); flow F-3 in [screens.md](../../design/screens.md); REST needs R-05–R-09.
- 2026-12-18: T-033 registers and lists repositories only. Changing the default branch and removing a repository (S-07)
  need `PATCH` / `DELETE /api/projects/:projectId/repositories/:repositoryId` here, including what removal does to
  synchronized records (OQ-077).
- 2026-12-23: T-054 done: `GET /api/repositories/:repositoryId/health` (health, reasons, adapter version, latest runs,
  diagnostics, task source candidates) and `POST /api/repositories/:repositoryId/sync` (full resync, 409
  `no_integration` / `integration_paused`, 503 `unavailable`) are the S-07 sync panel's data (OQ-130–OQ-134).
