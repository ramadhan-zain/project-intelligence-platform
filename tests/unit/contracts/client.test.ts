// Typed REST client (T-012, FR-8.4): /health and a list route, against a stubbed fetch.
import {
  ApiClientError,
  createClient,
  defineRoute,
  encodeQuery,
  type HealthResponse,
  healthRoute,
  ListQuery,
  type ListResponse,
  listOf,
  repeated,
  sortBy,
  streamProjectChangesRoute,
} from "@pip/contracts";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";

// Test-only list route: proves the list envelope and typing without shaping a real resource (T-032 owns projects).
const Item = z.object({ id: z.string(), name: z.string() });
const listItemsRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/items",
  operationId: "listItems",
  summary: "test route",
  tag: "test",
  auth: "member",
  params: z.object({ projectId: z.string() }),
  query: ListQuery.extend({
    status: repeated(z.enum(["todo", "blocked"])).optional(),
    sort: sortBy(["name", "updated_at"]).optional(),
  }),
  responses: { 200: listOf(Item) },
  errors: ["not_found", "validation_failed"],
});

const patchItemRoute = defineRoute({
  method: "PATCH",
  path: "/api/items/:itemId",
  operationId: "patchItem",
  summary: "test route",
  tag: "test",
  auth: "member",
  params: z.object({ itemId: z.string() }),
  body: z.object({ name: z.string() }),
  responses: { 200: Item },
  errors: ["version_conflict"],
});

function stubFetch(status: number, body: unknown) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return vi.fn<typeof fetch>(async () => new Response(text, { status }));
}

const health: HealthResponse = { status: "ok", service: "api", version: "0.1.0", dependencies: {} };

describe("typed client", () => {
  it("calls /health without input and types the result", async () => {
    const fetch = stubFetch(200, health);
    const client = createClient({ baseUrl: "http://api.test/", fetch });
    const res = await client.call(healthRoute);
    expectTypeOf(res).toEqualTypeOf<HealthResponse>();
    expect(res).toEqual(health);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("http://api.test/health");
    expect(init?.method).toBe("GET");
    expect(init?.credentials).toBe("include");
  });

  it("returns a 503 /health body, because the route lists it as expected", async () => {
    const client = createClient({
      baseUrl: "http://api.test",
      fetch: stubFetch(503, { ...health, status: "down" }),
    });
    await expect(client.call(healthRoute)).resolves.toMatchObject({ status: "down" });
  });

  it("calls a list route with path params, repeated filters, sort and a bearer token", async () => {
    const page = { items: [{ id: "t1", name: "One" }], next_cursor: "c2", total: 3 };
    const fetch = stubFetch(200, page);
    const client = createClient({ baseUrl: "http://api.test", token: "pip_tok", fetch });
    const res = await client.call(listItemsRoute, {
      params: { projectId: "p 1" },
      query: { status: ["todo", "blocked"], sort: "-updated_at", limit: 20 },
    });
    expectTypeOf(res).toEqualTypeOf<ListResponse<{ id: string; name: string }>>();
    expect(res.items[0]?.name).toBe("One");
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(
      "http://api.test/api/projects/p%201/items?status=todo&status=blocked&sort=-updated_at&limit=20",
    );
    expect(((init?.headers ?? {}) as Record<string, string>).authorization).toBe("Bearer pip_tok");
  });

  it("requires params and body when the route has them (compile time)", () => {
    const client = createClient({ baseUrl: "http://api.test", fetch: stubFetch(200, {}) });
    expectTypeOf(client.call<typeof listItemsRoute>)
      .parameter(1)
      .toExtend<{ params: { projectId: string } }>();
    expectTypeOf(client.call<typeof patchItemRoute>)
      .parameter(1)
      .toExtend<{ params: { itemId: string }; body: { name: string } }>();
  });

  it("sends JSON body and If-Match on writes", async () => {
    const fetch = stubFetch(200, { id: "i1", name: "New" });
    const client = createClient({ baseUrl: "http://api.test", fetch });
    await client.call(patchItemRoute, { params: { itemId: "i1" }, body: { name: "New" } }, { ifMatch: 4 });
    const [, init] = fetch.mock.calls[0] ?? [];
    const headers = (init?.headers ?? {}) as Record<string, string>;
    expect(init?.method).toBe("PATCH");
    expect(init?.body).toBe('{"name":"New"}');
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["if-match"]).toBe("4");
  });

  it("throws ApiClientError with the parsed envelope on an error status", async () => {
    const envelope = { error: "version_conflict", message: "stale", current: { id: "i1", name: "Old" } };
    const client = createClient({ baseUrl: "http://api.test", fetch: stubFetch(409, envelope) });
    const err = await client
      .call(patchItemRoute, { params: { itemId: "i1" }, body: { name: "x" } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect(err).toMatchObject({ status: 409, body: envelope });
  });

  it("maps a non-JSON or foreign error body to internal", async () => {
    const client = createClient({
      baseUrl: "http://api.test",
      fetch: stubFetch(502, "<html>Bad gateway</html>"),
    });
    await expect(client.call(healthRoute)).rejects.toMatchObject({
      status: 502,
      body: { error: "internal", message: "unexpected HTTP 502" },
    });
  });

  it("refuses a path with a missing parameter", async () => {
    const client = createClient({ baseUrl: "http://api.test", fetch: stubFetch(200, {}) });
    await expect(client.call(listItemsRoute, { params: {} as { projectId: string } })).rejects.toThrow(
      /missing path parameter "projectId"/,
    );
  });
});

describe("encodeQuery", () => {
  it("drops undefined and null and repeats arrays", () => {
    expect(encodeQuery({ a: undefined, b: null, c: ["x", "y"], d: false })).toBe("?c=x&c=y&d=false");
    expect(encodeQuery({})).toBe("");
    expect(encodeQuery()).toBe("");
  });
});

describe("event stream routes (T-038)", () => {
  it("refuses to call a stream route and sends no request", async () => {
    const fetch = vi.fn();
    const client = createClient({ baseUrl: "https://pip.test", fetch });
    await expect(
      client.call(streamProjectChangesRoute, {
        query: { project_id: "0b9f0c4e-8a51-4b8e-9f3a-2d5c7e1a9b10" },
      }),
    ).rejects.toThrow(/EventSource/);
    expect(fetch).not.toHaveBeenCalled();
  });
});
