# T-129 — Risk thresholds setting

**Phase:** 8 — UI · **Release:** R4 · **Status:** done 2027-01-02 · **Size:** S
**Satisfies:** FR-6.2 · **Depends on:** T-088 · **Gated by:** —
**Files:** `apps/web/src/components/projects/project-settings.tsx`, `packages/contracts/src/api/projects.ts`

## Goal

A project manager changes the project's risk thresholds (OQ-098: `blocked_days`, `approval_pending_days`) in project
settings, instead of only through the stored `projects.settings.risk_thresholds` that T-088 reads (OQ-191).

## Acceptance

- [x] `PATCH /api/projects/:projectId` takes `settings.risk_thresholds` (each a whole number 1–365, `null` for the defaults) with `If-Match`, audited
- [x] Project settings shows both thresholds with their defaults; the PM overview and management view use the saved values
- [x] Tests: integration for the route and its validation, e2e for the settings field

## Notes

- 2027-01-01: created by T-088 close (OQ-191 left editing to a follow-up).
- 2027-01-02: built. Contract: `RiskThresholdsSetting` on `ProjectSettings`, `settings.risk_thresholds` on
  `UpdateProjectBody` (strict object; each threshold 1–365 or `null`, the whole object `null` for all defaults) and
  `RISK_THRESHOLD_DEFAULTS` mirroring @pip/domain (unit test keeps them equal). API merges a patch into the stored
  overrides (`withRiskThresholds`), dropping refused stored values; only overrides are stored (OQ-098), an empty set
  removes the key; the existing `project.updated` audit records settings before/after. Settings screen: two number
  fields under "Delivery risk thresholds", empty = default, placeholder and hint name it; saving refreshes the PM
  overview's risks and the management view. REST contract 1.36.
