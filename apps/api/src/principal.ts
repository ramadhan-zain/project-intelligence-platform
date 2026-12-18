// Who calls a `member` route (rest-api-contract.md §Auth). Session users now (T-030); API tokens are T-062.
import type { FastifyReply, FastifyRequest } from "fastify";

export interface Principal {
  type: "user";
  userId: string;
  sessionId: string;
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
