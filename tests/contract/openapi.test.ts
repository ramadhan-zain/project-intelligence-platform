// OpenAPI snapshot (T-012, FR-8.4): the document generated from the contract routes must match the
// committed apps/api/openapi.json. Intended change → `make schemas` and commit the diff (it shows in review).
import { readFileSync } from "node:fs";
import { buildOpenApi } from "@pip/api/openapi";
import { defineRoute, ROUTES } from "@pip/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const committed = JSON.parse(readFileSync("apps/api/openapi.json", "utf8"));

describe("openapi.json", () => {
  it("matches the committed snapshot", () => {
    expect(buildOpenApi()).toEqual(committed);
  });

  it("documents every contract route", () => {
    const operationIds = Object.values(
      committed.paths as Record<string, Record<string, { operationId: string }>>,
    )
      .flatMap((ops) => Object.values(ops))
      .map((op) => op.operationId);
    expect(operationIds.sort()).toEqual(ROUTES.map((r) => r.operationId).sort());
  });

  it("changes when a route schema changes", () => {
    const changed = defineRoute({
      ...ROUTES[0],
      responses: { 200: z.object({ status: z.literal("ok") }) },
    });
    expect(buildOpenApi([changed])).not.toEqual(committed);
  });

  it("documents path and query parameters and error responses", () => {
    const route = defineRoute({
      method: "GET",
      path: "/api/projects/:projectId/items",
      operationId: "listItems",
      summary: "test route",
      tag: "test",
      auth: "member",
      params: z.object({ projectId: z.string() }),
      query: z.object({ status: z.union([z.string(), z.array(z.string())]).optional() }),
      body: z.object({ name: z.string() }),
      responses: { 200: z.object({}) },
      errors: ["not_found", "validation_failed", "bad_request"],
    });
    const op = buildOpenApi([route]).paths["/api/projects/{projectId}/items"]?.get as {
      parameters: { name: string; in: string; required: boolean; explode?: boolean }[];
      responses: Record<string, { description: string }>;
      security: unknown[];
      requestBody?: unknown;
    };
    expect(op.parameters).toMatchObject([
      { name: "projectId", in: "path", required: true },
      { name: "status", in: "query", required: false, explode: true },
    ]);
    expect(op.responses["400"]?.description).toBe("bad_request, validation_failed");
    expect(op.responses["404"]?.description).toBe("not_found");
    expect(op.security).toHaveLength(2);
    expect(op.requestBody).toBeDefined();
  });
});
