# T-047 — Documentation discovery

**Phase:** 5 — Integrations · **Release:** R2 · **Status:** done 2026-12-22 · **Size:** M
**Satisfies:** FR-3.14, FR-3.11, AC-4 · **Depends on:** T-011, T-006 · **Gated by:** —
**Files:** `apps/worker/src/adapters/docs-discovery/`

## Goal

Documents are discovered from configured paths and, without a config, from the conventions in `adapter-contract.md`, then stored as canonical documents with category, commit and path.

## Acceptance

- [x] `repo-a` (configured) and `repo-b` (conventions only) both yield architecture and agent-instruction docs
- [x] Unknown doc types stored as `custom`
- [x] Unchanged files (same blob sha) not re-versioned
- [x] Tests: `tests/unit/adapters/docs-discovery.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-20: from T-051: `documentation.*` events are `skipped` / `unsupported_event_type` until a processor is added to `PROCESSORS` in `apps/worker/src/processors/events.ts` (OQ-115).
- 2026-12-22: `discoverDocuments({ repositoryId, branch, commitSha, updatedAt, files, documentation?, tasks?,
  known?, read })` in `apps/worker/src/adapters/docs-discovery/` (exported as `@pip/worker/adapters/docs-discovery`)
  returns canonical documents for new or changed files (each checked against `CanonicalDocument`, with
  `metadata.blob_sha` and `metadata.discovered_by`), `unchanged`, `removed`, conventional task source candidates
  and diagnostics. "Not re-versioned" is proved at the adapter: a file whose blob sha equals `known[path]` is not
  read and yields no document, so the store has nothing to version. Listing the tree, reading blobs (OQ-034),
  storing documents through `createDocument` / `updateDocument` and keeping `blob_sha` from `metadata` are T-052's;
  what a `removed` path does to the stored document is open for T-052 (T-048 marks removed decisions
  `superseded`). Precedence, conventions and diagnostics: OQ-121 (new, assumed).
- 2026-12-22: closed. `make lint` green, unit tests green (counts in the PR), trace green. No integration tests:
  pure function over a given tree and reader.
