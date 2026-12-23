# T-052 — Initial synchronization

**Phase:** 6 — Workers / background · **Release:** R2 · **Status:** done 2026-12-23 · **Size:** M
**Satisfies:** FR-3.15, FR-3.7 · **Depends on:** T-046, T-047, T-048 · **Gated by:** —
**Files:** `apps/worker/src/sync/initial.ts`, `apps/worker/src/sync/reader.ts`, `apps/worker/src/sync/folder-reader.ts`, `packages/db/src/repository-sync.ts`

## Goal

Connecting a repository runs an initial pull sync at the default branch head: discover sources, read tasks, documents and decisions, import recent commits and open PRs.

## Acceptance

- [x] Fixture repo connected via the folder reader (OQ-126; via the mock once T-045 lands) → tasks, docs, decisions present; status `synchronized` (= `active` + `last_synced_at`, OQ-125)
- [x] Initial sync is idempotent (second run changes nothing)
- [x] Tests: `tests/integration/worker/initial-sync.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-09: from T-023: synchronized documents are written through `createDocument` / `updateDocument` with `origin = repository`, integration, `source_path`, `external_id`, `source_reference` and `source_commit`; upsert key `(project_id, source, external_id)` (OQ-045).
- 2026-12-22: from T-046 / T-047 / T-048: the three built-in adapters are pure functions over a tree listing and a
  blob reader (`@pip/worker/adapters/markdown-tasks`, `/docs-discovery`, `/decisions`); this job lists the tree at
  the head commit, parses `.project-sync.yaml` (`parseProjectSyncConfig`), passes the stored `blob_sha` per path
  (documents keep it in `metadata.blob_sha`) and stores the diagnostics. Decisions removed at the source come back
  as `superseded`: `technical_decisions` needs a column for that mark (migration). What a removed document does
  (`removed` of docs discovery) is still to decide (OQ-121).
- 2026-12-23: OQ-125–OQ-129 recorded (assumed). `runInitialSync` reads the default branch head through a
  `RepositoryReader` port (`apps/worker/src/sync/reader.ts`): `.project-sync.yaml` (invalid → diagnostics,
  conventions apply), Markdown tasks as `task.created` events keyed `initial:<blob sha>:<task id>` and processed in
  the same transaction (unchanged file → duplicates), documents and decisions upserted on their source keys and
  skipped by blob sha, commits of the last 30 days (≤ 100) and open pull requests inserted when new, then
  integration and repository `active` with `last_synced_at`. One tenant transaction per sync. Migration 0016 adds
  `technical_decisions.blob_sha`; `yaml` is now a worker dependency. The `sync` queue is consumed in
  `apps/worker/src/index.ts` with no production reader yet: a job is refused until T-040 adds the GitHub reader
  and enqueues the job on `installation_repositories.added`. `folderReader` reads a local folder for tests.
  For T-054: removed documents / superseded decisions are left untouched and diagnostics are only the job's
  return value and log line (OQ-128). For T-045: switch the test's reader to the mock when it exists.
