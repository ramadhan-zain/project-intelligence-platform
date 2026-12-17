// API error handler answers every error with the contract envelope (T-012, FR-8.4).

import { buildServer, HttpError, registerRoute } from "@pip/api/server";
import { ApiError, defineRoute } from "@pip/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

const echoRoute = defineRoute({
  method: "POST",
  path: "/api/echo/:id",
  operationId: "echo",
  summary: "test route",
  tag: "test",
  auth: "none",
  params: z.object({ id: z.string().uuid() }),
  body: z.object({ name: z.string().min(1) }),
  responses: { 200: z.object({ id: z.string(), name: z.string() }) },
  errors: ["validation_failed"],
});

const boomRoute = defineRoute({
  method: "GET",
  path: "/api/boom/:kind",
  operationId: "boom",
  summary: "test route",
  tag: "test",
  auth: "none",
  params: z.object({ kind: z.string() }),
  responses: { 200: z.object({}) },
  errors: [],
});

function server() {
  const app = buildServer({ checks: {} });
  registerRoute(app, echoRoute, async ({ params, body }) => ({ id: params.id, name: body.name }));
  registerRoute(app, boomRoute, async ({ params }) => {
    if (params.kind === "source") {
      throw new HttpError("source_owned", "status is owned by the repository", {
        issues: [{ field: "status", owner: "api-repo", source_path: "docs/tasks/T-1.md" }],
      });
    }
    if (params.kind === "conflict") throw new HttpError("version_conflict", "stale", { current: { v: 3 } });
    throw new Error("database password is hunter2");
  });
  return app;
}

let app: ReturnType<typeof server> | undefined;
afterEach(async () => {
  await app?.close();
});

describe("API error envelope", () => {
  it("passes validated params and body to the handler", async () => {
    app = server();
    const id = "6f1c1d1e-5b8a-4c39-9a51-2c7e7b0d6a10";
    const res = await app.inject({ method: "POST", url: `/api/echo/${id}`, payload: { name: "x" } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ id, name: "x" });
  });

  it("answers 400 validation_failed with one issue per invalid field", async () => {
    app = server();
    const res = await app.inject({ method: "POST", url: "/api/echo/not-a-uuid", payload: { name: "" } });
    expect(res.statusCode).toBe(400);
    const body = ApiError.parse(res.json());
    expect(body.error).toBe("validation_failed");
    expect(body.issues?.[0]?.field).toBe("params.id");
  });

  it("answers 400 bad_request for malformed JSON", async () => {
    app = server();
    const res = await app.inject({
      method: "POST",
      url: "/api/echo/x",
      headers: { "content-type": "application/json" },
      payload: "{",
    });
    expect(res.statusCode).toBe(400);
    expect(ApiError.parse(res.json()).error).toBe("bad_request");
  });

  it("answers 404 not_found for an unknown route", async () => {
    app = server();
    const res = await app.inject({ method: "GET", url: "/api/nothing" });
    expect(res.statusCode).toBe(404);
    expect(ApiError.parse(res.json()).error).toBe("not_found");
  });

  it("carries issues for source_owned and the current record for version_conflict", async () => {
    app = server();
    const owned = await app.inject({ method: "GET", url: "/api/boom/source" });
    expect(owned.statusCode).toBe(422);
    expect(owned.json()).toMatchObject({ error: "source_owned", issues: [{ owner: "api-repo" }] });
    const conflict = await app.inject({ method: "GET", url: "/api/boom/conflict" });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toEqual({ error: "version_conflict", message: "stale", current: { v: 3 } });
  });

  it("answers 500 internal without leaking the error message", async () => {
    app = server();
    const res = await app.inject({ method: "GET", url: "/api/boom/crash" });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "internal", message: "Internal server error" });
  });

  it("still serves /health through the contract route", async () => {
    app = buildServer({ checks: { postgres: async () => false } });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
    expect(res.headers["x-release-version"]).toMatch(/^\d+\.\d+\.\d+/);
    expect(res.json()).toMatchObject({ status: "down", dependencies: { postgres: "down" } });
  });
});
