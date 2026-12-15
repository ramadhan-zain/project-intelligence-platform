# T-027 — Secrets encryption and token hashing

**Phase:** 3 — Persistence · **Release:** R1 · **Status:** done 2026-12-15 · **Size:** M
**Satisfies:** NFR-7, NFR-8, AC-29 · **Depends on:** T-020 · **Gated by:** —
**Files:** `packages/db/src/crypto.ts`, `packages/db/src/credentials.ts`, `packages/db/src/schema/credentials.ts`, `packages/db/migrations/0005_credentials.sql`, `packages/db/scripts/rotate-secrets.ts`

## Goal

Integration secrets are encrypted with AES-256-GCM (key id stored for rotation) and integration / API tokens are stored only as hashes, scoped to one integration or one user-organization pair.

## Acceptance

- [x] Round-trip encrypt / decrypt; tampered ciphertext rejected
- [x] Key rotation re-encrypts with a new key id
- [x] Tokens shown once on creation, verified by hash, scoped; no plaintext in DB or logs
- [x] Tests: `tests/unit/db/crypto.test.ts`, `tests/integration/db/tokens.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-15: OQ-046 (assumed) settles key format and rotation, token format, the pre-tenant token lookup and API
  token scopes. Key format kept as DEPLOYMENT.md already had it (`openssl rand -hex 32`); previous keys in
  `SECRETS_ENCRYPTION_PREVIOUS_KEYS`; re-encryption is `make db-rotate-secrets` (owner role, crosses organizations).
- 2026-12-15: for T-037 / T-062 — resolve a presented token with `resolveIntegrationToken` / `resolveApiToken`
  (no tenant context needed), then open `withTenant` for the organization it returns. `resolve_api_token` already
  refuses suspended members, revoked and expired tokens; which scope each endpoint needs is T-062's. The app role
  may only update `revoked_at` (and an API token's `name`). No `last_used_at` yet: add it with T-062 if wanted.
- 2026-12-15: `make lint` needs Node 22 or 24 locally (dependency-cruiser refuses Node 23).
- 2026-12-15: closed. Built `crypto.ts` (AES-256-GCM with integration id and secret name as associated data,
  key ring with SHA-256 key ids, `Secret` that logs as `[redacted]`, `pip_it_` / `pip_pat_` tokens stored as
  SHA-256), `credentials.ts` (store / read / rotate integration secrets, create / revoke / resolve tokens),
  migration 0005 (`integration_secrets`, `integration_tokens`, `api_tokens` with RLS, column-level UPDATE grants,
  two SECURITY DEFINER lookups) and `make db-rotate-secrets`. OQ-046 stays assumed (TL), as OQ-041–045 did; no
  D-number. Checks: lint clean, 31 unit (16 in `crypto.test.ts`), 176 integration (16 in `tokens.test.ts`),
  trace 189 / 189. No new backlog task: `last_used_at` is optional for T-062.
