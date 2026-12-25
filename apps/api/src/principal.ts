// Who calls a `member` route (rest-api-contract.md §Auth): a session user (T-030) or an API token (T-062).
import type { ApiTokenScope } from "@pip/contracts";
import type { FastifyReply, FastifyRequest } from "fastify";

export interface Principal {
  /** `user`: a session cookie. `api_token`: `Authorization: Bearer pip_pat_…` (agents, OQ-020). */
  type: "user" | "api_token";
  userId: string;
  /** The session of a `user` principal; null for an API token. */
  sessionId: string | null;
  /** The token of an `api_token` principal: every request stays in its organization and scopes (OQ-137). */
  token: { id: string; organizationId: string; scopes: ApiTokenScope[] } | null;
  user: { id: string; name: string; email: string; image: string | null };
}

/** Resolves the caller of a `member` route or throws `401 unauthorized`. */
export type Authenticate = (req: FastifyRequest, reply: FastifyReply) => Promise<Principal>;

declare module "fastify" {
  interface FastifyInstance {
    authenticate: Authenticate;
  }
  interface FastifyRequest {
    /** Set before the handler of every `member` route; null on `none` routes. */
    principal: Principal | null;
  }
}
