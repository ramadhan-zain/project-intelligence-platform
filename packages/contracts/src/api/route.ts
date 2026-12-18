import type { z } from "zod";
import type { ApiErrorCode } from "./errors.js";

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

/**
 * One REST route, defined once. `apps/api` registers and validates it, `apps/api/src/openapi.ts` documents
 * it and the typed client (`client.ts`) derives its argument and result types from it.
 */
export interface RouteDef {
  method: HttpMethod;
  /** Fastify-style path, e.g. `/api/projects/:projectId`. */
  path: string;
  operationId: string;
  summary: string;
  tag: string;
  /** `none`: public. `member`: session cookie (web) or `Authorization: Bearer <API token>` (agents). */
  auth: "none" | "member";
  params?: z.ZodObject;
  query?: z.ZodObject;
  body?: z.ZodType;
  /** Expected bodies by status. A status not listed here is an error answered with `ApiError`. */
  responses: Partial<Record<number, z.ZodType>>;
  /**
   * The 200 answer is a `text/event-stream` whose messages carry the 200 schema as `data` (SSE). The typed
   * client does not call such a route; the browser opens it with `EventSource`.
   */
  stream?: boolean;
  /** Error codes the route can answer with (documented in OpenAPI). */
  errors: readonly ApiErrorCode[];
}

/** Identity helper that keeps the literal type of a route for the client. */
export function defineRoute<const D extends RouteDef>(route: D): D {
  return route;
}

/** Fills `:name` segments of a route path from `params`, URL-encoded. */
export function buildPath(path: string, params: Record<string, string | number> = {}): string {
  return path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`missing path parameter "${name}" for ${path}`);
    return encodeURIComponent(String(value));
  });
}

type Field<D, K extends string> = D extends { [P in K]: infer S extends z.ZodType } ? S : never;
type ResponseUnion<R> = { [S in keyof R]: R[S] extends z.ZodType ? z.output<R[S]> : never }[keyof R];

/** What a client call passes: `params` / `body` required when the route has them, `query` optional. */
export type RouteInput<D extends RouteDef> = ([Field<D, "params">] extends [never]
  ? { params?: never }
  : { params: z.input<Field<D, "params">> }) &
  ([Field<D, "query">] extends [never] ? { query?: never } : { query?: z.input<Field<D, "query">> }) &
  ([Field<D, "body">] extends [never] ? { body?: never } : { body: z.input<Field<D, "body">> });

/** Union of the route's expected response bodies. */
export type RouteOutput<D extends RouteDef> = ResponseUnion<D["responses"]>;
