# T-025 — Schema git activity

**Phase:** 3 — Persistence · **Release:** R2 · **Status:** done 2026-12-19 · **Size:** M
**Satisfies:** FR-2.7, FR-2.12, FR-2.13, FR-4.8 · **Depends on:** T-021 · **Gated by:** —
**Files:** `packages/db/src/schema/git.ts`

## Goal

Commits, branches, pull requests, releases and the task↔commit / task↔PR link tables (with link source) are stored; all relationships are optional per repository.

## Acceptance

- [x] Relationship list of FR-2.12 representable; no FK forces a repository to provide any entity
- [x] Changed files stored per commit; PR status history kept
- [x] Link rows record their source (branch, message, description, adapter, manual)
- [x] Tests: `tests/integration/db/git.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-19: `packages/db/src/schema/git.ts`, migration `0014_git.sql`. Items per repository: `branches`,
  `commits` (`changed_files text[]`), `pull_requests` (FR-2.7 fields, `merged` ⇔ `merged_at`), append-only
  `pull_request_status_history` (UPDATE/DELETE revoked from `pip_app`; `event_id` has no FK so history outlives
  event retention), `releases` (OQ-039). Links: `task_commits`, `task_pull_requests`, `task_branches` (one row per
  task and item, `source` = `GIT_LINK_SOURCES` = domain `LINK_SOURCES`, `suppressed` only on `manual`), and
  `decision_changes` (decision → exactly one commit or PR). Every item and link is tied to its project by a
  composite FK, none is required (FR-2.13). OQ-109 added for task↔branch, decision↔change, history and changed
  files. `technical_decisions` gained `(id, project_id, organization_id)` unique; drizzle emitted it after the FK
  that needs it, so it was moved by hand to the top of the migration. Requirement↔task stays T-080's.
- 2026-12-19: closed. lint clean; `make test` 503 passed; `make test-integration` 384 passed (24 files, 12 new in
  `git.test.ts`); trace 189/189. OQ-109 stays `assumed` (no D-nnn). Follow-ups already in the backlog: T-041 /
  T-042 / T-044 write these tables, T-043 resolves links; T-060 is no longer blocked by T-025.
