// Personal API tokens (T-062, FR-8.5, NFR-17, OQ-137). Any active member creates, lists and revokes their own
// tokens in an organization, with a session only (api-tokens.ts refuses a token here). Creation and revocation are
// audited in the data layer (`api_token.created`, `api_token.revoked`).
import {
  type ApiToken as ApiTokenBody,
  createApiTokenRoute,
  listApiTokensRoute,
  revokeApiTokenRoute,
} from "@pip/contracts";
import {
  type ApiToken,
  createApiToken,
  type Database,
  getApiToken,
  listApiTokens,
  listMemberships,
  revokeApiToken,
  withTenant,
} from "@pip/db";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { decodeCursor, nextCursor } from "../lib/http.js";
import { requireMember } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";

export interface TokenDeps {
  db: Database;
}

function toTokenBody(token: ApiToken): ApiTokenBody {
  return {
    id: token.id,
    organization_id: token.organizationId,
    name: token.name,
    scopes: token.scopes as ApiTokenBody["scopes"],
    hint: token.hint,
    expires_at: token.expiresAt?.toISOString() ?? null,
    revoked_at: token.revokedAt?.toISOString() ?? null,
    created_at: token.createdAt.toISOString(),
  };
}

const tokenNotFound = () => new HttpError("not_found", "API token not found");

export function registerTokenRoutes(app: FastifyInstance, { db }: TokenDeps): void {
  registerRoute(app, listApiTokensRoute, async ({ query, req }) => {
    const principal = req.principal as Principal;
    const orgId = query.organization_id;
    await requireMember(db, principal, orgId);
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, { orgId, userId: principal.userId }, (tx) =>
      listApiTokens(tx, principal.userId, { offset, limit: query.limit }),
    );
    return { items: items.map(toTokenBody), next_cursor: nextCursor(offset, items.length, total), total };
  });

  registerRoute(app, createApiTokenRoute, async ({ body, req, reply }) => {
    const principal = req.principal as Principal;
    const orgId = body.organization_id;
    await requireMember(db, principal, orgId);
    const { token, record } = await withTenant(db, { orgId, userId: principal.userId }, (tx) =>
      createApiToken(tx, {
        organizationId: orgId,
        userId: principal.userId,
        name: body.name,
        scopes: body.scopes,
        expiresAt: body.expires_at ? new Date(body.expires_at) : null,
      }),
    );
    reply.code(201);
    return { ...toTokenBody(record), token: token.reveal() };
  });

  registerRoute(app, revokeApiTokenRoute, async ({ params, req, reply }) => {
    const principal = req.principal as Principal;
    // The token's organization is one of the caller's active memberships; another user's token is not found.
    const memberships = (await listMemberships(db, principal.userId)).filter((m) => m.status === "active");
    for (const { organization } of memberships) {
      const tenant = { orgId: organization.id, userId: principal.userId };
      const found = await withTenant(db, tenant, async (tx) => {
        const token = await getApiToken(tx, params.tokenId);
        if (!token || token.userId !== principal.userId) return false;
        // Revoking a revoked token changes nothing and is not audited again.
        await revokeApiToken(tx, token.id);
        return true;
      });
      if (found) {
        reply.code(204);
        return null;
      }
    }
    throw tokenNotFound();
  });
}
