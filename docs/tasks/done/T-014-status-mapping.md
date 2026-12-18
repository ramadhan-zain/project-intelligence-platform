# T-014 — Status mapping

**Phase:** 2 — Domain · **Release:** R2 · **Status:** done 2026-12-18 · **Size:** S
**Satisfies:** FR-3.10, AC-3 · **Depends on:** — · **Gated by:** —
**Files:** `packages/domain/src/status-mapping.ts`

## Goal

External task statuses map to canonical statuses through an adapter's mapping table, the original value is always kept, and unmapped values produce a diagnostic instead of a silent guess.

## Acceptance

- [x] Mapping from source §4.3 example works (pending → todo, completed → done, …)
- [x] Result always carries `original_status`
- [x] Unmapped value → `todo` plus a warning item for sync diagnostics
- [x] Tests: `tests/unit/domain/status-mapping.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: done. `packages/domain/src/status-mapping.ts`: `compileStatusMapping(stored)` checks targets are
  canonical and refuses keys that normalize alike but map differently; `mapStatus(value, mapping)` matches
  exact, then normalized (OQ-102), passes canonical values without an entry, else `todo` plus an
  `unmapped_status` warning; `original_status` is always the value as written. Follow-up for T-046: read
  `tasks.mapping.status`, compile it once per sync, and record warnings in the sync diagnostics (T-054).
