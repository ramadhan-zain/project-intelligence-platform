# T-024 — Schema events sync audit

**Phase:** 3 — Persistence · **Release:** R1 · **Status:** done 2026-11-30 · **Size:** M
**Satisfies:** FR-2.6, FR-9.7, FR-9.9, FR-10.5 · **Depends on:** T-021 · **Gated by:** —
**Files:** `packages/db/src/schema/events.ts`

## Goal

Raw project events (original payload untouched), sync results, dead-letter events and the audit log are stored; a unique key on source and external event id deduplicates intake.

## Acceptance

- [x] `INSERT … ON CONFLICT DO NOTHING` on `(integration_id, source_name, external_event_id)` reports duplicates
- [x] `payload` stored as received (jsonb + raw text hash)
- [x] Audit log append-only for the app role (no UPDATE / DELETE grant)
- [x] Tests: `tests/integration/db/events.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-11-30: OQ-044 added as assumed. Events are written through `recordEvents` (`packages/db/src/events.ts`), which hashes the raw text and returns `{ stored, duplicates }`. `0003_events.sql` has a hand-added `REVOKE UPDATE, DELETE` on `audit_log`; drizzle-kit does not track grants. ARCHITECTURE.md dedup key corrected to include the integration.
- 2026-11-30: closed. `make lint` clean, unit 15 passed, integration 123 passed, fresh-database migration verified, trace 189/189. Follow-ups noted on T-037, T-040 and T-056; the app role can still update `project_events` (needed for `enqueued_at` and payload retention), so payload immutability relies on the code. Unblocked T-036, T-039 and T-050.
