# T-035 — Document api versions restore

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** ready · **Size:** M
**Satisfies:** FR-11.1, FR-11.2, FR-11.4, FR-11.5 · **Depends on:** T-023 · **Gated by:** —
**Files:** `apps/api/src/routes/documents.ts`

## Goal

Native Markdown documents can be created and edited; every document (native or synced) exposes its versions, a diff between two versions and restore for native documents.

## Acceptance

- [ ] Restore creates a new version (history never rewritten)
- [ ] Restore of a repository-sourced document refused (source owns it)
- [ ] Visibility enforced on read
- [ ] Document restore and delete audited: actions added to `AUDIT_ACTIONS`, a test asserts each row (OQ-030, OQ-080)
- [ ] Tests: `tests/integration/api/documents.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-09: from T-023: write through `createDocument` / `updateDocument` (`@pip/db`); a direct `tx.update(documents)` writes no version row. `document_versions` is append-only for the app role, so restore = `updateDocument` with the old title and content. "Repository-sourced" = `origin = repository`. `private` visibility (creator only) and `document_links` target checks are this task's job (OQ-045).
- 2026-12-18: from T-038: queue the realtime change with `notifyProjectChange(tx, notice)` (`@pip/db`) in the same transaction as the write (document published or restored: `document.published`); PostgreSQL delivers it on commit only (OQ-081).
