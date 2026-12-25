# T-106 — Uat harness

**Phase:** 9 — Testing · **Release:** R3 · **Status:** active 2026-12-25 · **Size:** M
**Satisfies:** tooling · **Depends on:** T-102 · **Gated by:** —
**Files:** `docs/uat/UAT.md`, `tools/seed/`

## Goal

A seed script builds the UAT data set (two orgs, shared project, two repos) and `UAT.md` has filled setup, steps and expected results for every AC.

## Acceptance

- [x] `make uat-seed` produces the data set on a fresh stack
- [x] Every AC section in `UAT.md` complete (no `<…>`)
- [ ] Tests: manual UAT run recorded in `UAT.md`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-25: `tools/seed/uat.ts` (`make uat-seed`): drives the API in-process (sign-up, invitations accepted from
  the captured mail, projects, members, repositories, milestone, native tasks with a blocker and a comment,
  documents incl. a private one, Dana's read/write token), connects `pip-sample/repo-a` and `repo-b` through the
  App's installation webhook fixture and runs their initial syncs over an in-process GitHub mock, then inserts as
  the owner what has no API yet (requirements `REQ-1` with two versions, `REQ-2`; the *Checkout* share with
  Globex). Writes the served repositories to `.uat/repos/` (repo-b with its own `.project-sync.yaml`, as T-102);
  `make uat-mock` serves them (`GITHUB_MOCK_REPOS`) so the running worker reads the same. Idempotent: a second run
  says the set is there. Verified on a freshly migrated database (11 tasks over both conventions, 8 documents,
  the unmapped-status warning, blocked list, private-document visibility). `docs/uat/UAT.md`: setup, data set,
  shell helpers, and setup / steps / expected for all 30 ACs; ACs of undelivered tasks (T-073, T-080–T-084, T-090,
  T-094) name the task and are written against the same data. Open: the manual UAT run, by the owner on the
  target host, recorded in each **Result**.
