# T-043 — Task association

**Phase:** 5 — Integrations · **Release:** R2 · **Status:** done 2026-12-25 · **Size:** M
**Satisfies:** FR-4.6, FR-4.7, BR-017 · **Depends on:** T-015, T-041, T-042 · **Gated by:** —
**Files:** `apps/worker/src/processors/task-links.ts`, `apps/api/src/routes/task-links.ts`

## Goal

Commits, branches and PRs are linked to tasks automatically from names / messages / descriptions and adapter links, and users can add or remove links manually.

## Acceptance

- [x] Branch, commit and PR fixtures produce links with the right source
- [x] Manual link via API survives re-sync; manual unlink is not re-created automatically
- [x] Tests: `tests/integration/github/task-links.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-25: `apps/worker/src/processors/task-links.ts` links each applied branch (name), new commit (message) and
  newest pull request action (head branch, title, body), and each commit and pull request a pull sync stores, to the
  tasks of the pattern's integration, through `mergeTaskLinks` (manual > adapter > branch > description > message);
  a task created from its source is linked to stored activity that names it. The sync keeps
  `tasks.mapping.id_pattern` on the integration as `configuration.task_id_pattern`. Row I/O in
  `packages/db/src/task-links.ts`. Manual links: `GET/POST/DELETE /api/tasks/:taskId/links` (REST 1.18, path as
  screens.md R-18), a removal stored as a manual suppression. Choices: OQ-145. Tests:
  `tests/integration/github/task-links.test.ts` (6), link assertions in `initial-sync.test.ts`. Follow-up: no
  built-in adapter sends explicit links yet (`adapter` source kept for T-096); activity stored before an
  integration's first sync with a pattern is linked only when re-delivered or when its task is created.
