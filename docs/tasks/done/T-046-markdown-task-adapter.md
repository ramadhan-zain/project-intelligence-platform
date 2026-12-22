# T-046 — Markdown task adapter

**Phase:** 5 — Integrations · **Release:** R2 · **Status:** done 2026-12-22 · **Size:** M
**Satisfies:** FR-3.13, FR-3.10, AC-2, AC-3 · **Depends on:** T-011, T-014, T-006 · **Gated by:** —
**Files:** `apps/worker/src/adapters/markdown-tasks/`

## Goal

A built-in adapter parses Markdown task files using the configured id pattern, title / description mapping and status mapping, yielding canonical tasks with source references.

## Acceptance

- [x] `repo-a/BACKLOG.md` and `repo-b/TASKS.md` both parse with their own mappings
- [x] Line / heading anchor stored as source reference
- [x] Unparseable entries reported in diagnostics, not dropped silently
- [x] Tests: `tests/unit/adapters/markdown-tasks.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-22: `parseMarkdownTasks({ path, content, mapping, updatedAt })` in
  `apps/worker/src/adapters/markdown-tasks/` (exported as `@pip/worker/adapters/markdown-tasks`) returns canonical
  tasks (each checked against `CanonicalTask`) and diagnostics; reading the file at a commit and parsing
  `.project-sync.yaml` stay with the sync job (T-052). `repo-a` is read through its own config, `repo-b` through a
  mapping given in the test (it has no config; T-052 reports it as a candidate). Source reference
  `{ type: "markdown", path, reference: "<path>#<anchor>", line }`; only `path` and `reference` are stored today.
  Entry shapes, anchors and diagnostic codes: OQ-120 (new, assumed).
- 2026-12-22: closed. `make lint` green, `make test` 543 + 4 (web) passed, coverage gate green, trace 189/189.
  No integration tests: the adapter is a pure parser (no I/O). Follow-up in T-052: read the file at the commit,
  parse `.project-sync.yaml`, store the diagnostics.
