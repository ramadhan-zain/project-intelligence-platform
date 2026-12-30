# T-126 — Report time zone setting

**Phase:** 8 — UI · **Release:** R4 · **Status:** done 2026-12-30 · **Size:** S
**Satisfies:** FR-12.3 · **Depends on:** T-087 · **Gated by:** —
**Files:** `apps/web/src/components/org/general-settings.tsx`, `packages/contracts/src/api/organizations.ts`

## Goal

Owners and admins pick the organization's report time zone in general settings, instead of writing
`settings.time_zone` through the API, and the API refuses a name that is not an IANA time zone (OQ-029, OQ-180).

## Acceptance

- [x] General settings shows the time zone (default UTC) and saves it with `If-Match`
- [x] `PATCH /api/organizations/:orgId` refuses an unknown `settings.time_zone` with `400 validation_failed`
- [x] Tests: `tests/integration/api/organizations.test.ts`, `tests/e2e/org-admin.spec.ts`

## Notes

- 2026-12-30: created by T-087 close. The reports job reads `organizations.settings.time_zone` and treats a missing
  or unknown name as UTC (OQ-180); today any member with settings rights can set it through the API, unchecked.
- 2026-12-30: started. Correction to the note above: `PATCH` took only `name` and `slug` (OQ-069), so nothing set
  the time zone but SQL; this task adds the write path (OQ-183, REST 1.30). The e2e test went into the existing
  settings spec, `tests/e2e/org-admin.spec.ts`; `org-settings.spec.ts` does not exist.
- 2026-12-30: done. Contract: `settings: { time_zone }` on `UpdateOrganizationBody`, strict (other keys refused),
  checked by `isTimeZone` (`Intl.DateTimeFormat`, the reports job's own test, so `UTC` passes though
  `Intl.supportedValuesOf` leaves it out). `updateOrganization` merges it into `settings`, keeps other keys, `null`
  removes it, an unchanged value writes nothing. General settings has a time zone select (UTC first, then the
  browser's names; an unlisted stored name stays selectable). OQ-183 assumed; no D-nnn. No follow-ups.
