# T-015 — Task id extraction

**Phase:** 2 — Domain · **Release:** R2 · **Status:** done 2026-12-18 · **Size:** S
**Satisfies:** FR-4.6, BR-017 · **Depends on:** — · **Gated by:** —
**Files:** `packages/domain/src/task-links.ts`

## Goal

Task ids are extracted from branch names, commit messages and PR text with the project's id patterns, each link carrying its source kind, and explicit adapter / manual links always take precedence.

## Acceptance

- [x] `feature/TASK-102-authentication` and `feat(auth): … [TASK-102]` both yield TASK-102 with the right link source
- [x] Several patterns per project (one per repository adapter) supported
- [x] Manual and adapter links override and survive re-extraction
- [x] Tests: `tests/unit/domain/task-links.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: done. `packages/domain/src/task-links.ts`: `compilePatterns` (one pattern per integration,
  whole-token, case-sensitive; a pattern that does not compile or matches "" is refused), `extractTaskLinks`
  (branch, message, description), `mergeTaskLinks` (manual > adapter > branch > description > message; convention
  links replaced on re-extraction; a manual suppression keeps convention from re-linking), `activeLinks`
  (OQ-101). Follow-up for T-043: store links with their source, record a manual unlink as a suppression, and map
  `link_method` for the screen (`convention` for branch / message / description, `manual`; R-18).
