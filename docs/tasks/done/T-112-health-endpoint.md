# T-112 — Health endpoint

**Phase:** 10 — Deployment · **Release:** R1 · **Status:** done 2026-12-18 · **Size:** S
**Satisfies:** infra · **Depends on:** — · **Gated by:** —
**Files:** `apps/api/src/routes/health.ts`

## Goal

`GET /health` returns per-dependency status (PostgreSQL, Redis) cached for a few seconds and the release version in `X-Release-Version`.

## Acceptance

- [x] Dependency down → `503` with that dependency marked `down`
- [x] Version header equals the root `package.json` version
- [x] Tests: `tests/integration/api/health.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-11-20: bootstrap delivered `/health` with cached per-dependency status, 503 on failure and `X-Release-Version`; remaining: verify version header in the prod image.
- 2026-12-18: done. The route existed in `server.ts` since bootstrap; moved to `apps/api/src/routes/health.ts`.
  New: a check that throws or does not answer within 1.5 s counts as `down` (it answered 500, or waited on a
  driver's connect timeout); the 2 s cache is now tested; the test asserts `X-Release-Version` and `version`
  equal the root `package.json` version (one version, D-003). The worker's own health (Gate 7) is not part of
  this task.
