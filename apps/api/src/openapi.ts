// OpenAPI 3.1 document built from the contract routes (packages/contracts/src/api). The committed
// snapshot apps/api/openapi.json is checked by tests/contract/openapi.test.ts; `make schemas` rewrites it.
import { API_ERROR_STATUS, ApiError, REST_API_CONTRACT_VERSION, ROUTES, type RouteDef } from "@pip/contracts";
import { z } from "zod";

type JsonSchema = Record<string, unknown>;

function jsonSchema(schema: z.ZodType, io: "input" | "output"): JsonSchema {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { target: "draft-2020-12", io }) as JsonSchema;
  return rest;
}

function parameters(schema: z.ZodObject | undefined, location: "path" | "query") {
  if (!schema) return [];
  const json = jsonSchema(schema, "input") as {
    properties?: Record<string, JsonSchema>;
    required?: string[];
  };
  return Object.entries(json.properties ?? {}).map(([name, s]) => ({
    name,
    in: location,
    required: location === "path" || (json.required ?? []).includes(name),
    schema: s,
    ...(location === "query" && "anyOf" in s ? { style: "form", explode: true } : {}),
  }));
}

const json = (schema: JsonSchema) => ({ content: { "application/json": { schema } } });
const errorRef = { $ref: "#/components/schemas/ApiError" };

function operation(route: RouteDef) {
  const responses: Record<string, unknown> = {};
  for (const [status, schema] of Object.entries(route.responses)) {
    if (!schema) continue;
    const body = jsonSchema(schema, "output");
    responses[status] =
      route.stream && status === "200"
        ? {
            description: "Server-Sent Events; each message's `data` is this schema",
            content: { "text/event-stream": { schema: body } },
          }
        : { description: `HTTP ${status}`, ...json(body) };
  }
  const codesByStatus = new Map<number, string[]>();
  for (const code of route.errors) {
    const status = API_ERROR_STATUS[code];
    codesByStatus.set(status, [...(codesByStatus.get(status) ?? []), code]);
  }
  for (const [status, codes] of [...codesByStatus].sort(([a], [b]) => a - b)) {
    responses[String(status)] = { description: codes.sort().join(", "), ...json(errorRef) };
  }
  return {
    operationId: route.operationId,
    summary: route.summary,
    tags: [route.tag],
    ...(route.auth === "member"
      ? { security: [{ bearerAuth: [] }, { sessionCookie: [] }] }
      : { security: [] }),
    parameters: [...parameters(route.params, "path"), ...parameters(route.query, "query")],
    ...(route.body ? { requestBody: { required: true, ...json(jsonSchema(route.body, "input")) } } : {}),
    responses,
  };
}

export function buildOpenApi(routes: readonly RouteDef[] = ROUTES) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of routes) {
    const path = route.path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, "{$1}");
    paths[path] = { ...paths[path], [route.method.toLowerCase()]: operation(route) };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Project Intelligence Platform REST API",
      version: REST_API_CONTRACT_VERSION,
      description: "Conventions: docs/fsd/rest-api-contract.md",
    },
    paths,
    components: {
      schemas: { ApiError: jsonSchema(ApiError, "output") },
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", description: "API token (agents, OQ-020)" },
        sessionCookie: {
          type: "apiKey",
          in: "cookie",
          name: "pip_session",
          description: "Web session cookie (OQ-002, OQ-058); `__Secure-pip_session` in production",
        },
      },
    },
  };
}
