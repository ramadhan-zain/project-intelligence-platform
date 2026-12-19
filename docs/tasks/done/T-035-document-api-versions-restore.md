# T-035 — Document api versions restore

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** done 2026-12-19 · **Size:** M
**Satisfies:** FR-11.1, FR-11.2, FR-11.4, FR-11.5 · **Depends on:** T-023 · **Gated by:** —
**Files:** `apps/api/src/routes/documents.ts`

## Goal

Native Markdown documents can be created and edited; every document (native or synced) exposes its versions, a diff between two versions and restore for native documents.

## Acceptance

- [x] Restore creates a new version (history never rewritten)
- [x] Restore of a repository-sourced document refused (source owns it)
- [x] Visibility enforced on read
- [x] Document restore and delete audited: actions added to `AUDIT_ACTIONS`, a test asserts each row (OQ-030, OQ-080)
- [x] Tests: `tests/integration/api/documents.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-09: from T-023: write through `createDocument` / `updateDocument` (`@pip/db`); a direct `tx.update(documents)` writes no version row. `document_versions` is append-only for the app role, so restore = `updateDocument` with the old title and content. "Repository-sourced" = `origin = repository`. `private` visibility (creator only) and `document_links` target checks are this task's job (OQ-045).
- 2026-12-18: from T-038: queue the realtime change with `notifyProjectChange(tx, notice)` (`@pip/db`) in the same transaction as the write (document published or restored: `document.published`); PostgreSQL delivers it on commit only (OQ-081).
- 2026-12-19: done. Routes (REST contract 1.11): list (type, origin, repository / `platform`, q; sort updated_at,
  title), create (native Markdown), read, `PATCH` with `If-Match`, `DELETE`, versions, one version, `diff?from=&to=`
  (line LCS in `apps/api/src/lib/diff.ts`; `lines: null` above 4M line pairs, both contents always returned),
  restore. New domain action `document.write` (= task writers, internal only; ARCHITECTURE §6 row); restore and
  delete also need the document's creator or `project.manage` (S-10 assumption), exposed as `can_restore`.
  Visibility: the list's reach is computed by `can()` per visibility, so list and single read agree; a document the
  caller may not read is `404`. Delete is soft (`documents.deleted_at` / `deleted_by`, migration 0012): history is
  kept (versions are append-only), deleted documents vanish from every read, and `app.find_document_scope`
  resolves a document id for members only (like `find_task_scope`). Restore copies the version's title and content
  (visibility stays as now) through `updateDocument`, so it is a new version; restoring content equal to the
  current one writes nothing. Audit actions `document.restored` (before / after version, `restored_from`) and
  `document.deleted` added to `AUDIT_ACTIONS`, asserted in `tests/integration/api/audit.test.ts`. Each write
  queues `document.published` (`created` / `updated` / `deleted`). Not done here: the change note R-24 mentions (no
  column yet) and `POST /api/documents/:id/accept` (T-064).
