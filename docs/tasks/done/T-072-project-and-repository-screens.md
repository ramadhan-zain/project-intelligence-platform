# T-072 — Project and repository screens

**Phase:** 8 — UI · **Release:** R1 · **Status:** done 2026-12-23 · **Size:** M
**Satisfies:** FR-1.3, FR-1.6, FR-3.19 · **Depends on:** T-070, T-033, T-054 · **Gated by:** —
**Files:** `apps/web/src/app/[orgSlug]/p/[projectId]/settings/`, `apps/web/src/components/projects/`

## Goal

Managers create projects, manage members, register repositories and see each integration's health and diagnostics, and trigger full resync.

## Acceptance

- [x] Two repositories registered on one project from the UI
- [x] Integration health and last errors visible; resync button audited
- [x] Tests: `tests/e2e/project-settings.spec.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-17: design (T-069): [S-05 projects](../../design/wireframes/05-projects.html), [S-06 project settings](../../design/wireframes/06-project-settings.html), [S-07 repositories](../../design/wireframes/07-repositories.html); flow F-3 in [screens.md](../../design/screens.md); REST needs R-05–R-09.
- 2026-12-18: T-033 registers and lists repositories only. Changing the default branch and removing a repository (S-07)
  need `PATCH` / `DELETE /api/projects/:projectId/repositories/:repositoryId` here, including what removal does to
  synchronized records (OQ-077).
- 2026-12-23: T-054 done: `GET /api/repositories/:repositoryId/health` (health, reasons, adapter version, latest runs,
  diagnostics, task source candidates) and `POST /api/repositories/:repositoryId/sync` (full resync, 409
  `no_integration` / `integration_paused`, 503 `unavailable`) are the S-07 sync panel's data (OQ-130–OQ-134).
- 2026-12-23: done. S-05: *New project* dialog (owners, admins) opening the new project's settings; search, status
  (default all but archived), "my projects", sort (last activity, name, target date), 50 a page; cards show
  description, manager, target date, role, repository count, last activity. S-06 (`…/settings`): project fields,
  progress rule and members (add from active organization members, change role, remove), editable with
  `project.manage`, read-only otherwise. S-07 (`…/settings/repositories`): register (owner/name or a pasted GitHub
  URL), list, and per repository a sync panel for managers from `/health` (health, reasons, adapter version, mode,
  last run, last errors, diagnostics), polled every 30 s while open, with *Full resync* (audited by the API as
  `integration.sync_requested`). Project nav *Settings* enabled. Follow-up T-122: edit default branch and remove a
  repository (OQ-077 still open on removal). E2E checked against the dev stack, all 5 specs pass.
