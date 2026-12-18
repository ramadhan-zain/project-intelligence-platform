// Rate limit of the auth routes (OQ-058): fixed window per route and client address, counted in PostgreSQL.
import { countAuthRequest, type Database } from "@pip/db";
import type { FastifyReply, FastifyRequest } from "fastify";
import { HttpError } from "../errors.js";

export type RateLimit = (req: FastifyRequest, reply: FastifyReply, route: string) => Promise<void>;

/** Throws `429 rate_limited` with `Retry-After` once a client goes over `max` requests in the window. */
export function createRateLimit(db: Database, opts: { windowSeconds: number; max: number }): RateLimit {
  return async (req, reply, route) => {
    const { count, resetsIn } = await countAuthRequest(db, `${route}:${req.ip}`, opts.windowSeconds);
    if (count > opts.max) {
      reply.header("retry-after", String(resetsIn));
      throw new HttpError("rate_limited", "Too many requests, try again later");
    }
  };
}
