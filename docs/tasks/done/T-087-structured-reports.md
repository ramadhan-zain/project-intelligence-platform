# T-087 — Structured reports

**Phase:** 6 — Workers / background · **Release:** R4 · **Status:** done 2026-12-30 · **Size:** L
**Satisfies:** FR-12.3, FR-12.4, FR-11.6 · **Depends on:** T-051, T-080 · **Gated by:** —
**Files:** `apps/worker/src/jobs/reports/`, `packages/db/src/reports.ts`, `.dependency-cruiser.cjs`

## Goal

Daily, weekly, milestone, requirement-change, outstanding-approval and QA-status reports, plus the generated overview documents, are built from structured records on schedule (OQ-029) without LLM calls.

## Acceptance

- [x] Each report type generated from seed data; stored as `generated` documents
- [x] No report path imports the LLM provider module
- [x] Tests: `tests/integration/worker/reports.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-30: OQ-179 – OQ-182 recorded (PO accepted the proposals): daily reports at 08:00 org time on the previous
  local day, weekly on Monday on the previous week; `organizations.settings.time_zone` (IANA, default UTC); job
  every 15 minutes, made once due and missing; reports `custom` + `metadata.report_type`, FR-11.6 documents living
  under their categories; non-archived projects only. FR-11.6's weekly progress report is the weekly project summary.
- 2026-12-30: queries in `packages/db/src/reports.ts` (tenant context, bounded lists); period maths, Markdown and the
  job in `apps/worker/src/jobs/reports/`, scheduled on the maintenance queue. New dependency rule
  `no-llm-in-reports` (`reachable`, so an LLM module reached through another module is caught too); guard cases in
  `tests/unit/guards/no-llm.test.ts`, period cases (half-hour zones, DST) in `tests/unit/worker/report-period.test.ts`.
  No screen sets the time zone yet, and missed earlier periods are not back-filled (OQ-180).
- 2026-12-30: closed. Lint, 710 unit and 739 integration tests green; trace 189 / 189. OQ-179 – OQ-182 stay
  `assumed` (no D-nnn); no REST or MCP contract changed (`settings` was already a free record). Follow-up: T-126
  (time zone in general settings, validated). T-094 now waits on T-088 only.
