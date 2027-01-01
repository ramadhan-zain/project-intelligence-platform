# T-129 — Risk thresholds setting

**Phase:** 8 — UI · **Release:** R4 · **Status:** ready · **Size:** S
**Satisfies:** FR-6.2 · **Depends on:** T-088 · **Gated by:** —
**Files:** `apps/web/src/components/projects/project-settings.tsx`, `packages/contracts/src/api/projects.ts`

## Goal

A project manager changes the project's risk thresholds (OQ-098: `blocked_days`, `approval_pending_days`) in project
settings, instead of only through the stored `projects.settings.risk_thresholds` that T-088 reads (OQ-191).

## Acceptance

- [ ] `PATCH /api/projects/:projectId` takes `settings.risk_thresholds` (each a whole number 1–365, `null` for the defaults) with `If-Match`, audited
- [ ] Project settings shows both thresholds with their defaults; the PM overview and management view use the saved values
- [ ] Tests: integration for the route and its validation, e2e for the settings field

## Notes

- 2027-01-01: created by T-088 close (OQ-191 left editing to a follow-up).
