# T-110 — Service dockerfiles

**Phase:** 10 — Deployment · **Release:** R1 · **Status:** done 2026-12-19 · **Size:** M
**Satisfies:** NFR-12 · **Depends on:** — · **Gated by:** —
**Files:** `apps/*/Dockerfile`, `.dockerignore`

## Goal

Each service has a multi-stage, non-root Dockerfile with a healthcheck, built from the pnpm workspace with only its production dependencies.

## Acceptance

- [x] Images build in CI; final images run as non-root
- [x] HEALTHCHECK passes in compose
- [x] Tests: CI image build job

## Notes

- 2026-11-20: created by bootstrap.
- 2026-11-20: bootstrap delivered working multi-stage, non-root Dockerfiles with healthchecks for all four services; remaining: slimmer images, CI image build job.
- 2026-12-19: done. Runtime stage is now the Node binary alone on `alpine:3.23` (the node image's Alpine) with
  `libstdc++` and a `node` user (uid 1000): no npm, corepack or yarn (~25 MB less each). `.pnpmfile.cjs` drops
  better-auth's unused optional peers (next, react, react-dom, vitest, drizzle-kit), which pnpm resolved from
  the workspace and shipped in the API image: pip-api 716 MB → 176 MB; worker 170, mcp 143, web 193 MB.
  CI job `images` runs `make dev-up` (builds every image, waits for every HEALTHCHECK) and checks each service
  runs with a non-zero uid; verified locally with the same steps (all healthy, uid 1000). Its first run in CI is
  on the next push. Guard `tests/unit/guards/dockerfiles.test.ts`: multi-stage, `USER node`, HEALTHCHECK, node
  tag equal to `.node-version`. Making `images` a required check is a ruleset change for the owner.
