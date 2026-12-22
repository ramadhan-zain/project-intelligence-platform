# T-052 — Initial synchronization

**Phase:** 6 — Workers / background · **Release:** R2 · **Status:** ready · **Size:** M
**Satisfies:** FR-3.15, FR-3.7 · **Depends on:** T-046, T-047, T-048 · **Gated by:** —
**Files:** `apps/worker/src/sync/initial.ts`

## Goal

Connecting a repository runs an initial pull sync at the default branch head: discover sources, read tasks, documents and decisions, import recent commits and open PRs.

## Acceptance

- [ ] Fixture repo connected via mock → tasks, docs, decisions present; status `synchronized`
- [ ] Initial sync is idempotent (second run changes nothing)
- [ ] Tests: `tests/integration/worker/initial-sync.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-09: from T-023: synchronized documents are written through `createDocument` / `updateDocument` with `origin = repository`, integration, `source_path`, `external_id`, `source_reference` and `source_commit`; upsert key `(project_id, source, external_id)` (OQ-045).
- 2026-12-22: from T-046 / T-047 / T-048: the three built-in adapters are pure functions over a tree listing and a
  blob reader (`@pip/worker/adapters/markdown-tasks`, `/docs-discovery`, `/decisions`); this job lists the tree at
  the head commit, parses `.project-sync.yaml` (`parseProjectSyncConfig`), passes the stored `blob_sha` per path
  (documents keep it in `metadata.blob_sha`) and stores the diagnostics. Decisions removed at the source come back
  as `superseded`: `technical_decisions` needs a column for that mark (migration). What a removed document does
  (`removed` of docs discovery) is still to decide (OQ-121).
