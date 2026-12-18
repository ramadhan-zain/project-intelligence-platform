# T-006 — Two sample repositories fixture

**Phase:** 0 — Unblock · **Release:** R2 · **Status:** done 2026-12-18 · **Size:** S
**Satisfies:** tooling · **Depends on:** — · **Gated by:** —
**Files:** `tests/fixtures/repos/repo-a/`, `tests/fixtures/repos/repo-b/`

## Goal

Two fixture repositories with different structures (source §4.1 A and B) exist in the test tree, so adapter and end-to-end tests can prove AC-1 and AC-2.

## Acceptance

- [x] `repo-a`: `CLAUDE.md`, `BACKLOG.md` (`TASK-n` headings), `docs/architecture.md`, `docs/requirements.md`, `.project-sync.yaml`
- [x] `repo-b`: `AGENTS.md`, `TASKS.md` (different status words), `documentation/system-design.md`, no config file
- [x] README in `tests/fixtures/repos/` lists what each fixture is meant to prove
- [x] Tests: used by T-046, T-047, T-102

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: done. `repo-a/` (CLAUDE.md, BACKLOG.md with `## TASK-n` headings and `Status:` lines, docs/,
  src/, `.project-sync.yaml` = source §4.3 example plus `TASK-5` with an unmapped `on hold`) and `repo-b/`
  (AGENTS.md, TASKS.md checklist `WEB-n` with non-canonical status words, documentation/, app/, no config).
  `tests/fixtures/repos/README.md` says what each proves (AC-1 – AC-4). `tests/unit/fixtures/repos.test.ts`
  keeps the fixtures consistent with that (files, config, mapping). The fourth box ("used by T-046, T-047,
  T-102") is met when those tasks land; nothing to verify yet. The Markdown task syntax here is a proposal:
  T-046 may adjust it, and should then change the fixture and this test together.
