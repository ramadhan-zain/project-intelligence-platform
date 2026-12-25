# T-122 — Repository edit and removal

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** done 2026-12-25 · **Size:** M
**Satisfies:** FR-1.6, FR-1.7 · **Depends on:** T-072 · **Gated by:** —
**Files:** `packages/contracts/src/api/repositories.ts`, `apps/api/src/routes/repositories.ts`, `apps/web/src/components/projects/repositories.tsx`

## Goal

Project managers change a repository's default branch and remove a repository from S-07, and the removal's effect on synchronized records is decided and shown in the confirm dialog (OQ-077).

## Acceptance

- [x] `PATCH /api/projects/:projectId/repositories/:repositoryId` changes the default branch (`If-Match`), audited
- [x] `DELETE …/repositories/:repositoryId` follows the OQ-077 decision on synchronized records, audited
- [x] S-07 offers *Edit default branch* and *Remove* (confirm names what happens to synced records)
- [x] Contract and OpenAPI snapshot updated
- [x] Tests: `tests/integration/api/repositories.test.ts`, `tests/e2e/project-settings.spec.ts`

## Notes

- 2026-12-23: created by T-072 close. T-072 built register, list, health and full resync on S-07; the REST contract
  still has `GET` / `POST` only (OQ-077).
- 2026-12-25: OQ-077 position recorded: removal is soft (`repositories.removed_at`, migration 0019, with `version`
  for `If-Match`); the repository leaves lists, count, health and resync (`app.find_repository_scope` skips it), its
  integrations are paused and integration tokens revoked; synchronized records are kept. Re-registering to the same
  project revives the row. Audit actions `repository.updated`, `repository.removed`. S-07 rows get *Edit default
  branch* and *Remove*; the remove dialog says synced records stay as read-only history. REST 1.17.
