import type { ApiIssue, RouteDef } from "@pip/contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { z } from "zod";
import { HttpError } from "./errors.js";
import "./principal.js";

type Parsed<D, K extends string> = D extends { [P in K]: infer S extends z.ZodType }
  ? z.output<S>
  : undefined;
type Output<D extends RouteDef> = {
  [S in keyof D["responses"]]: D["responses"][S] extends z.ZodType ? z.input<D["responses"][S]> : never;
}[keyof D["responses"]];

export interface RouteContext<D extends RouteDef> {
  params: Parsed<D, "params">;
  query: Parsed<D, "query">;
  body: Parsed<D, "body">;
  req: FastifyRequest;
  reply: FastifyReply;
}

function parse(schema: z.ZodType | undefined, value: unknown, where: string): unknown {
  if (!schema) return undefined;
  const result = schema.safeParse(where === "body" ? value : (value ?? {}));
  if (result.success) return result.data;
  const issues: ApiIssue[] = result.error.issues.map((i) => ({
    field: [where, ...i.path.map(String)].join("."),
    message: i.message,
  }));
  throw new HttpError("validation_failed", `Invalid ${where}`, { issues });
}

/** Registers a contract route: params, query and body are validated with the route's Zod schemas. */
export function registerRoute<D extends RouteDef>(
  app: FastifyInstance,
  route: D,
  handler: (ctx: RouteContext<D>) => Promise<Output<D>>,
): void {
  app.route({
    method: route.method,
    url: route.path,
    handler: async (req, reply) => {
      if (route.auth === "member") req.principal = await app.authenticate(req, reply);
      const ctx = {
        params: parse(route.params, req.params, "params"),
        query: parse(route.query, req.query, "query"),
        body: parse(route.body, req.body, "body"),
        req,
        reply,
      } as RouteContext<D>;
      return handler(ctx);
    },
  });
}
