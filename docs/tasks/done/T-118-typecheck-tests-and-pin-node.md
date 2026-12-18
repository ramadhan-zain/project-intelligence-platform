# T-118 — Typecheck tests and pin node

**Phase:** 9 — Testing · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** S
**Satisfies:** tooling · **Depends on:** — · **Gated by:** —
**Files:** `package.json`, `Makefile`, `.github/workflows/ci.yml`, `.node-version`

## Goal

Type assertions in tests (`expectTypeOf`, `@ts-expect-error`) are enforced in CI, and local Node matches CI so
`make lint` (dependency-cruiser) runs on every machine.

## Acceptance

- [x] `pnpm typecheck` also runs `tsc -p tsconfig.json` over `tests/`; a wrong `expectTypeOf` fails CI
- [x] `.node-version` pins the CI Node version (22.21.1); `engines` excludes versions dependency-cruiser refuses
- [x] Tests: `make typecheck` and `make lint` in CI

## Notes

- 2026-12-17: created at T-012 close: T-012's client type assertions pass `tsc -p tsconfig.json` locally but CI
  only typechecks packages; `make lint` failed locally on Homebrew Node 23.7 (dependency-cruiser needs
  ^22 || ^24 || >=26).
- 2026-12-18: done (started and closed the same session). `pnpm typecheck` = packages, then `tsc -p
  tsconfig.json` over `tests/` and the Vitest configs; verified a wrong `expectTypeOf` fails it. 30 test type
  errors fixed: most from `fastify` not resolving at the root (now a root devDependency at the `apps/api`
  version), plus `RequestInfo`, untyped `postgres` rows, `TextDecoderStream` and `unknown` JSON in four tests.
  `.node-version` 22.21.1; CI's `setup-node` reads it (`node-version-file`), so the pin lives in one place;
  `engines.node` `^22 || ^24 || >=26`. Pnpm does not enforce `engines` (no `engine-strict`); a local Node 23
  still runs everything but `depcruise`. Volta users: `volta pin node@22.21.1` would add the `volta` field.
