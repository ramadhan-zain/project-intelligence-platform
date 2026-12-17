# T-118 — Typecheck tests and pin node

**Phase:** 9 — Testing · **Release:** R1 · **Status:** ready · **Size:** S
**Satisfies:** tooling · **Depends on:** — · **Gated by:** —
**Files:** `package.json`, `Makefile`, `.github/workflows/ci.yml`, `.node-version`

## Goal

Type assertions in tests (`expectTypeOf`, `@ts-expect-error`) are enforced in CI, and local Node matches CI so
`make lint` (dependency-cruiser) runs on every machine.

## Acceptance

- [ ] `pnpm typecheck` also runs `tsc -p tsconfig.json` over `tests/`; a wrong `expectTypeOf` fails CI
- [ ] `.node-version` pins the CI Node version (22.21.1); `engines` excludes versions dependency-cruiser refuses
- [ ] Tests: `make typecheck` and `make lint` in CI

## Notes

- 2026-12-17: created at T-012 close: T-012's client type assertions pass `tsc -p tsconfig.json` locally but CI
  only typechecks packages; `make lint` failed locally on Homebrew Node 23.7 (dependency-cruiser needs
  ^22 || ^24 || >=26).
