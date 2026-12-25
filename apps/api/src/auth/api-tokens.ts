// API token authentication (T-062, OQ-020, OQ-137, NFR-17). `Authorization: Bearer pip_pat_…` is looked up on
// every request, never cached: a revoked or expired token, or one whose user is no longer an active member, is
// refused on the very next request. A token stays in its organization (membership.ts) and its scopes: a `read`
// token may only call GET routes. Account routes (sign-in, invitations, tokens, creating an organization) need a
// session.
import { type Database, findUserProfile, resolveApiToken } from "@pip/db";
import type { FastifyRequest } from "fastify";
import { HttpError } from "../errors.js";
import type { Authenticate, Principal } from "../principal.js";

const BEARER = /^Bearer\s+(\S+)$/i;

/** The presented bearer token, or null when the request sends none. */
export function bearerToken(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const match = BEARER.exec(header);
  if (!match?.[1]) throw new HttpError("unauthorized", "Malformed Authorization header");
  return match[1];
}

/** Routes an API token may not call: they act on the account, not on one organization's records. */
function sessionOnly(req: FastifyRequest): boolean {
  const url = req.routeOptions.url ?? "";
  return (
    url.startsWith("/api/auth/") ||
    url.startsWith("/api/invitations/") ||
    url === "/api/tokens" ||
    url.startsWith("/api/tokens/") ||
    (url === "/api/organizations" && req.method === "POST")
  );
}

/** Resolves a presented API token to a principal; throws 401 when it is unknown, revoked or expired. */
export async function authenticateApiToken(db: Database, presented: string): Promise<Principal> {
  const grant = await resolveApiToken(db, presented);
  if (!grant) throw new HttpError("unauthorized", "Invalid or revoked API token");
  const user = await findUserProfile(db, grant.userId);
  if (!user) throw new HttpError("unauthorized", "Invalid or revoked API token");
  return {
    type: "api_token",
    userId: grant.userId,
    sessionId: null,
    token: { id: grant.tokenId, organizationId: grant.organizationId, scopes: grant.scopes },
    user,
  };
}

/** Wraps the session authenticator: a request with a bearer token is authenticated by the token only. */
export function withApiTokens(db: Database, session: Authenticate): Authenticate {
  return async (req, reply) => {
    const presented = bearerToken(req);
    if (presented === null) return session(req, reply);
    const principal = await authenticateApiToken(db, presented);
    if (sessionOnly(req)) throw new HttpError("forbidden", "Sign in with a session to do this");
    if (req.method !== "GET" && !principal.token?.scopes.includes("write")) {
      throw new HttpError("forbidden", "This API token is read-only");
    }
    return principal;
  };
}
