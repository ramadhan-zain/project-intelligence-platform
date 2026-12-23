# T-122 — Repository edit and removal

**Phase:** 4 — Services / API · **Release:** R1 · **Status:** ready · **Size:** M
**Satisfies:** FR-1.6, FR-1.7 · **Depends on:** T-072 · **Gated by:** —
**Files:** `packages/contracts/src/api/repositories.ts`, `apps/api/src/routes/repositories.ts`, `apps/web/src/components/projects/repositories.tsx`

## Goal

Project managers change a repository's default branch and remove a repository from S-07, and the removal's effect on synchronized records is decided and shown in the confirm dialog (OQ-077).

## Acceptance

- [ ] `PATCH /api/projects/:projectId/repositories/:repositoryId` changes the default branch (`If-Match`), audited
- [ ] `DELETE …/repositories/:repositoryId` follows the OQ-077 decision on synchronized records, audited
- [ ] S-07 offers *Edit default branch* and *Remove* (confirm names what happens to synced records)
- [ ] Contract and OpenAPI snapshot updated
- [ ] Tests: `tests/integration/api/repositories.test.ts`, `tests/e2e/project-settings.spec.ts`

## Notes

- 2026-12-23: created by T-072 close. T-072 built register, list, health and full resync on S-07; the REST contract
  still has `GET` / `POST` only (OQ-077).
