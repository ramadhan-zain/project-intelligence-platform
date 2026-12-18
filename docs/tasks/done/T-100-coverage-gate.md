# T-100 — Coverage gate

**Phase:** 9 — Testing · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** S
**Satisfies:** NFR-15 · **Depends on:** — · **Gated by:** —
**Files:** `vitest.config.ts`, `.github/workflows/ci.yml`

## Goal

CI fails when line coverage over `packages/contracts` and `packages/domain` drops under 80 % (OQ-032).

## Acceptance

- [x] Threshold configured in `vitest.config.ts` and enforced by `make test` in CI
- [x] Lowering it requires a D-number
- [x] Tests: CI `check` job

## Notes

- 2026-11-20: created by bootstrap.
- 2026-11-20: bootstrap configured the 80 % thresholds in `vitest.config.ts` and runs them in CI `check`; remaining: confirm the gate fails a PR that drops coverage.
- 2026-12-18: done. Thresholds (80 % lines, functions, branches, statements over `packages/contracts` and
  `packages/domain`) were in `vitest.config.ts` since bootstrap and CI's `check` job runs `pnpm test`
  (`vitest run --coverage`). Added `tests/unit/guards/coverage-gate.test.ts`: the measured paths, every
  threshold ≥ 80 unless `docs/fsd/decisions.md` has a D-row naming coverage and the new value, and the CI step.
  Verified: lines 70 fails the guard; a 99.9 % threshold makes `make test` exit 2. Today: 98 % statements,
  95 % branches, 89 % functions, 98 % lines.
