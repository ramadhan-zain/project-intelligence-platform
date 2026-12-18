# T-016 — Authority and conflict rules

**Phase:** 2 — Domain · **Release:** R2 · **Status:** done 2026-12-18 · **Size:** M
**Satisfies:** BR-002, BR-003, BR-004, BR-005, BR-006 · **Depends on:** — · **Gated by:** —
**Files:** `packages/domain/src/authority.ts`

## Goal

A pure resolver decides, per entity and field, whether an incoming change applies, is skipped as stale, or is a conflict for human review, following the authority table and source sequence — never by timestamp alone.

## Acceptance

- [x] Authority table from BR-002 / BR-004 encoded as data, configurable per integration
- [x] Ordering uses source `sequence` / version before `occurred_at`
- [x] Generated or agent-generated sources can never overwrite authoritative fields (BR-003)
- [x] Every decision returns a result record (applied / stale / conflict + reason); nothing is dropped (BR-006)
- [x] Tests: `tests/unit/domain/authority.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: started. Assumed OQ-086 (result vocabulary = `sync_results` values, stale → `skipped`/`stale`),
  OQ-087 (non-owner with a different value → `conflict`/`not_owner`), OQ-088 (derived source → `skipped`/
  `derived_source`), OQ-089 (no rule → `conflict`/`no_authority`; new records take every field from the
  creator), OQ-090 (overrides in `repository_integrations.configuration.authority`, agent owners refused).
- `ownerOf` is the lookup T-034 needs for `editable_fields` and `422 source_owned`; T-051 calls `resolveChange`
  and `withOverrides`. Deletions are not modelled here: T-051 decides how a `*.deleted` event is resolved.
- 2026-12-18: done. `packages/domain/src/authority.ts` (`DEFAULT_AUTHORITY`, `withOverrides`, `ownerOf`,
  `resolveChange`, `compareOrder`, `isOwner`, `isDerived`); 67 unit tests, 100 % lines. OQ-086 – OQ-090 stay
  `assumed`. Follow-ups already tracked: T-034 (ownership checks on task writes), T-051 (calls the resolver,
  reads overrides, resolves deletions). No new task.
