// Personal API tokens (T-062, FR-8.5, NFR-17, OQ-020, OQ-137). A token belongs to one user in one organization and
// carries scopes; agents send it as `Authorization: Bearer <token>` to REST and MCP. Only a session manages tokens:
// a token cannot create, list or revoke tokens. The plaintext is in the create response only, never again.
import { z } from "zod";
import { ListQuery, listOf } from "./list.js";
import { defineRoute } from "./route.js";

/** `read`: GET routes and MCP read tools. `write`: also writes (OQ-137). */
export const API_TOKEN_SCOPES = ["read", "write"] as const;
export const ApiTokenScope = z.enum(API_TOKEN_SCOPES);
export type ApiTokenScope = z.infer<typeof ApiTokenScope>;

export const ApiToken = z.object({
  id: z.uuid(),
  organization_id: z.uuid(),
  name: z.string(),
  scopes: z.array(ApiTokenScope),
  /** `pip_pat_…` and the last four characters, to tell tokens apart. */
  hint: z.string(),
  expires_at: z.iso.datetime({ offset: true }).nullable(),
  revoked_at: z.iso.datetime({ offset: true }).nullable(),
  created_at: z.iso.datetime({ offset: true }),
});
export type ApiToken = z.infer<typeof ApiToken>;

/** The created token with its plaintext, shown once. */
export const IssuedApiToken = ApiToken.extend({ token: z.string() });
export type IssuedApiToken = z.infer<typeof IssuedApiToken>;

export const ListApiTokensQuery = ListQuery.extend({ organization_id: z.uuid() });
export type ListApiTokensQuery = z.infer<typeof ListApiTokensQuery>;

export const CreateApiTokenBody = z.object({
  organization_id: z.uuid(),
  name: z.string().trim().min(1).max(100),
  scopes: z
    .array(ApiTokenScope)
    .min(1)
    .transform((s) => [...new Set(s)])
    .default(["read"]),
  /** Absent or null: the token does not expire. Must lie in the future. */
  expires_at: z.iso
    .datetime({ offset: true })
    .nullable()
    .optional()
    .refine((v) => v == null || Date.parse(v) > Date.now(), { message: "Must lie in the future" }),
});
export type CreateApiTokenBody = z.infer<typeof CreateApiTokenBody>;

const TokenParams = z.object({ tokenId: z.uuid() });

export const listApiTokensRoute = defineRoute({
  method: "GET",
  path: "/api/tokens",
  operationId: "listApiTokens",
  summary: "The caller's API tokens in one organization, newest first, revoked ones included (session only)",
  tag: "tokens",
  auth: "member",
  query: ListApiTokensQuery,
  responses: { 200: listOf(ApiToken) },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const createApiTokenRoute = defineRoute({
  method: "POST",
  path: "/api/tokens",
  operationId: "createApiToken",
  summary: "Create an API token for the caller in one organization; the plaintext is returned once; audited",
  tag: "tokens",
  auth: "member",
  body: CreateApiTokenBody,
  responses: { 201: IssuedApiToken },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const revokeApiTokenRoute = defineRoute({
  method: "DELETE",
  path: "/api/tokens/:tokenId",
  operationId: "revokeApiToken",
  summary: "Revoke one of the caller's API tokens; refused from the next request on; audited",
  tag: "tokens",
  auth: "member",
  params: TokenParams,
  responses: { 204: z.null() },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const TOKEN_ROUTES = [listApiTokensRoute, createApiTokenRoute, revokeApiTokenRoute] as const;
