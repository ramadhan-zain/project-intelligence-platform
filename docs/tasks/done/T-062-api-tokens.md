# T-062 — Api tokens

**Phase:** 4 — Services / API · **Release:** R3 · **Status:** done 2026-12-25 · **Size:** S
**Satisfies:** FR-8.5, NFR-17 · **Depends on:** T-027, T-030 · **Gated by:** —
**Files:** `apps/api/src/routes/tokens.ts`

## Goal

Users create, list and revoke personal API tokens bound to one organization and scope, used by agents for REST and MCP.

## Acceptance

- [x] Revoked token refused on the very next request (REST and MCP)
- [x] Token creation and revocation audited
- [x] Tests: `tests/integration/api/tokens.test.ts`

## Notes

- 2026-11-20: created by bootstrap.
- 2026-12-18: from T-039: `createApiToken` / `revokeApiToken` already audit (`api_token.created`, `api_token.revoked`) in the
  data layer; the routes only call them. Assert the rows through the API here.
- 2026-12-25: routes `GET/POST /api/tokens`, `DELETE /api/tokens/:tokenId` (contract `packages/contracts/src/api/tokens.ts`,
  REST 1.16). `apps/api/src/auth/api-tokens.ts` wraps the session authenticator: a bearer token is resolved on every
  request (`app.resolve_api_token`), stays in its organization (`membership.ts` filters memberships and refuses
  another organization's project as `404`), `read` tokens only GET, account routes need a session (OQ-137). SSE
  re-checks the token per message (`isApiTokenLive`). `apps/mcp` now resolves the bearer token on `/mcp` (401 when
  unknown or revoked, else 501 until T-063); it depends on `@pip/db`.
