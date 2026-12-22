# T-057 — Schema version compatibility

**Phase:** 6 — Workers / background · **Release:** R2 · **Status:** done 2026-12-22 · **Size:** S
**Satisfies:** FR-3.21, FR-9.15 · **Depends on:** T-010, T-051 · **Gated by:** —
**Files:** `packages/contracts/src/events/upcasters.ts`, `docs/fsd/adapter-contract.md`

## Goal

Older event schema versions are upcast to the current one, and adapter compatibility rules state which adapter versions each platform version accepts.

## Acceptance

- [x] v1 payload accepted after a v2 is introduced (test with a synthetic v2)
- [x] Compatibility table in `adapter-contract.md`; unsupported adapter version rejected with a clear error
- [x] Tests: `tests/unit/contracts/upcasters.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-20: from T-051: an event whose `schema_version` has no payload schema is `skipped` / `unsupported_schema_version` in `apps/worker/src/processors/events.ts` (OQ-115); upgrading older versions plugs in there.
- 2026-12-22: `upcastPayload(eventType, schemaVersion, payload)` in `packages/contracts/src/events/upcasters.ts`
  checks a payload against its own version, then upcasts and checks one version at a time up to
  `currentSchemaVersion`; `EVENT_UPCASTERS` is empty while every type is at v1, and `missingUpcasters()` (asserted
  empty in the test) fails once a v2 lands without its upcaster. The worker's event processor now applies the
  upcast payload (`unsupported_schema_version` / `invalid_payload` reasons unchanged). Adapter versions:
  `ADAPTER_COMPATIBILITY` / `adapterVersionProblem` in `packages/contracts/src/adapter/compatibility.ts`, checked in
  `IntakeEvent` (400 at `source.adapter_version`, message names the range). Only platform-distributed adapters are
  constrained (`pip-sync`, T-049); a missing `adapter_version` is not refused, since the intake tests already post
  `pip-sync` events without one. adapter-contract.md 1.1 (§Compatibility), event-envelope-contract.md 1.2.
  OQ-123 (new, assumed).
- 2026-12-22: closed. Lint, unit and integration tests green (counts in the PR), trace green.
  Follow-up for T-049: `pip-sync` always sends `adapter_version` (its release version).
