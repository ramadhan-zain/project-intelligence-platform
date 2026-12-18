# T-010 — Event envelope and payload schemas

**Phase:** 1 — Contracts · **Release:** R1 · **Status:** done 2026-12-19 · **Size:** M
**Satisfies:** FR-9.2, FR-9.15 · **Depends on:** — · **Gated by:** —
**Files:** `packages/contracts/src/events/`, `packages/contracts/snapshots/event-envelope.schema.json`, `docs/fsd/event-envelope-contract.md`

## Goal

The event envelope and every v1 payload schema are defined once in `packages/contracts` with zod, exported as JSON Schema, and the event contract doc is frozen at 1.0.

## Acceptance

- [x] Envelope schema matches every row of `event-envelope-contract.md`; unknown `event_type` rejected
- [x] Payload schemas resolved by `(event_type, schema_version)`; an unsupported version fails with a clear issue
- [x] JSON Schema snapshot committed; contract doc version line says `1.0 frozen <date> (T-010)`
- [x] Tests: `tests/unit/contracts/envelope.test.ts`, `tests/contract/snapshots.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: OQ-104 – OQ-106 assumed. Canonical task / document written here (`src/adapter/canonical.ts`);
  document format and visibility values moved to contracts; `@pip/db` `EVENT_SOURCE_TYPES` = contracts' + `platform`.
  Intake (T-037) uses `parseEventIntakeBody`; one snapshot per payload version.
- 2026-12-19: closed. Checks: `make lint` clean, `make test` 470 passed, `make test-integration` 335 passed,
  trace 189/189. OQ-104 – OQ-106 stay `assumed` (approved as proposed, no D-number). Follow-ups: T-037 validates
  intake with `parseEventIntakeBody`; T-011 builds on `src/adapter/canonical.ts`; T-040 refines `git.*` only as
  `schema_version` 2; T-057 adds version-compatibility rules on top of `EVENT_PAYLOAD_SCHEMAS`.
