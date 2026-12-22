# T-048 — Decisions discovery

**Phase:** 5 — Integrations · **Release:** R2 · **Status:** done 2026-12-22 · **Size:** S
**Satisfies:** FR-3.5 · **Depends on:** T-047 · **Gated by:** —
**Files:** `apps/worker/src/adapters/decisions/`

## Goal

ADR-style decision files in the configured folder are read into technical decision records (title, context, decision, consequences) with source references.

## Acceptance

- [x] Standard ADR headings parsed; free-form files stored with the whole body as `decision`
- [x] Removed file marks the decision `superseded`, never deletes it
- [x] Tests: `tests/unit/adapters/decisions.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-20: from T-051: `decision.published` is `skipped` / `unsupported_event_type` until a processor is added to `PROCESSORS` in `apps/worker/src/processors/events.ts` (OQ-115).
- 2026-12-22: `discoverDecisions({ commitSha, files, path?, known?, read })` and `parseDecision(content, path)` in
  `apps/worker/src/adapters/decisions/` (exported as `@pip/worker/adapters/decisions`). Each record is checked
  against `DecisionPublishedPayloadV1` and carries `external_id` (path), `original_status`, `author_name`,
  `layout` (`standard` / `free_form`), `blob_sha` and `commit_sha`. Removed files come back in `superseded`
  (`source_removed`); the adapter has no delete output. **Follow-up (T-052):** `technical_decisions` has no status
  column, so storing the superseded mark needs a migration (e.g. `superseded_at`) when the sync job writes
  decisions. ADR rules: OQ-122 (new, assumed).
- 2026-12-22: closed. `make lint` green, unit tests green (counts in the PR), trace green. No integration tests:
  pure function over a given tree and reader.
