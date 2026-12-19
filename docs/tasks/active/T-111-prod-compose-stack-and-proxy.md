# T-111 — Prod compose stack and proxy

**Phase:** 10 — Deployment · **Release:** R1 · **Status:** active 2026-12-19 · **Size:** M
**Satisfies:** NFR-1 · **Depends on:** T-110 · **Gated by:** —
**Files:** `infra/prod/stack.yml`, `infra/caddy/Caddyfile`, `infra/compose.yml`

## Goal

The production stack (Caddy, web, api, worker, mcp, PostgreSQL, Redis) runs on one host with pinned image tags, and the stack-parity guard keeps it aligned with dev compose (D-002, OQ-024).

## Acceptance

- [ ] `docker compose -f infra/prod/stack.yml up -d` healthy on a clean VM
- [x] Stack-parity guard test green
- [x] Tests: `tests/unit/guards/stack-parity.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-11-20: bootstrap delivered `infra/prod/stack.yml`, Caddyfile and the stack-parity guard; remaining: clean-VM run.
- 2026-11-21: T-020 moved apps to the non-owner role `pip_app` (`DATABASE_URL` uses `APP_DB_PASSWORD`). The prod stack needs a one-shot `migrate` service (`pnpm db:migrate` with `DATABASE_MIGRATION_URL` = owner) that the apps depend on (`service_completed_successfully`); the image must ship `packages/db/migrations`; `APP_DB_PASSWORD` in `infra/prod/.env`.
- 2026-12-19: one-shot `migrate` service in `infra/prod/stack.yml` and `infra/compose.yml`: the API image running
  `node dist/migrate.js` (new `apps/api/src/migrate.ts`; `@pip/db` ships `migrations/`), owner URL built from
  `POSTGRES_*` and given to this service only; `api` and `worker` wait for `service_completed_successfully`. The
  parity guard maps `migrate` to the `pip-api` image. DEPLOYMENT.md: `APP_DB_PASSWORD` and `PUBLIC_URL` added to
  the secrets table, migrations now automatic. Verified locally, not on a VM: images from `make images` tagged
  `local/pip-*:v0.1.0`, the `/opt/pip` layout copied to a scratch folder with a fresh `.env` (secrets from
  `openssl`-style random values, `SITE_ADDRESS=:80`), `docker compose -f stack.yml up -d --wait` → migrate exited
  0, every service healthy, `/health` 200 with `X-Release-Version: v0.1.0`; a second `up --wait` re-ran migrations
  idempotently; every service runs as uid 1000; the browser smoke test passed against it. **Left open:** the
  clean-VM run (DEPLOYMENT.md §0–§7 on a fresh host with the GHCR images of a real tag).
