# T-011 — Adapter contract schemas

**Phase:** 1 — Contracts · **Release:** R2 · **Status:** done 2026-12-20 · **Size:** M
**Satisfies:** FR-3.1, FR-3.2, FR-3.3, FR-3.4, FR-3.5, FR-3.9, FR-3.11, FR-3.12 · **Depends on:** — · **Gated by:** —
**Files:** `packages/contracts/src/adapter/`, `docs/fsd/adapter-contract.md`

## Goal

The adapter contract is code: `.project-sync.yaml` v1 schema, canonical task and document schemas, canonical status and document category enums, and the logical operation names, all in `packages/contracts` with JSON Schema snapshots.

## Acceptance

- [x] `.project-sync.yaml` example from source §4.3 parses; invalid configs return path-specific issues
- [x] Unknown document category normalizes to `custom` with `metadata.original_type`
- [x] A config-less adapter (envelope only) is valid: no schema field requires the config file
- [x] Contract doc frozen at 1.0 (T-011)
- [x] Tests: `tests/unit/contracts/adapter.test.ts`, `tests/contract/snapshots.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-11-30: T-022 put `TASK_PRIORITIES` and `TASK_TYPES` in `packages/db/src/schema/tasks.ts`; move them to contracts here and import them in the schema.
- 2026-12-09: from T-023: move `DOCUMENT_FORMATS` / `DOCUMENT_VISIBILITIES` from `packages/db/src/schema/documents.ts` to contracts.
- 2026-12-20: config objects strict, unknown keys reported at their own path (OQ-110); YAML parsing left to the
  caller so `@pip/contracts` stays zod-only. Config enum is `TaskSourceKind` (`TaskSource` is the API's source
  reference). `TASK_PRIORITIES` / `TASK_TYPES` now imported in `@pip/db` from contracts; `@pip/domain` keeps
  its own copies (no contracts dependency). Formats / visibilities already moved by T-010.
- 2026-12-20: closed. Checks: `make lint` clean, `make test` 526 passed, `make test-integration` 384 passed,
  trace 189/189. OQ-110 stays `assumed` until the tech lead decides it (no D-nnn made).
