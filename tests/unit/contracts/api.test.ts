// REST base conventions (T-012, FR-8.4): error envelope, list query, filters and sort.
import {
  API_ERROR_STATUS,
  ApiError,
  buildPath,
  LIST_LIMIT_MAX,
  ListQuery,
  listOf,
  parseSort,
  repeated,
  sortBy,
} from "@pip/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod";

describe("error envelope", () => {
  it("accepts a source_owned refusal with field, owner and source path", () => {
    const body = {
      error: "source_owned",
      message: "status is owned by the repository",
      issues: [{ field: "status", owner: "api-repo", source_path: "docs/tasks/active/T-1.md" }],
    };
    expect(ApiError.parse(body)).toEqual(body);
    expect(API_ERROR_STATUS.source_owned).toBe(422);
  });

  it("rejects an unknown code", () => {
    expect(ApiError.safeParse({ error: "teapot", message: "no" }).success).toBe(false);
  });
});

describe("list conventions", () => {
  it("defaults limit to 50 and caps it at 100", () => {
    expect(ListQuery.parse({})).toEqual({ limit: 50 });
    expect(ListQuery.parse({ limit: "100", cursor: "abc" })).toEqual({ limit: 100, cursor: "abc" });
    expect(ListQuery.safeParse({ limit: String(LIST_LIMIT_MAX + 1) }).success).toBe(false);
    expect(ListQuery.safeParse({ limit: "0" }).success).toBe(false);
  });

  it("wraps items with next_cursor and optional total", () => {
    const List = listOf(z.object({ id: z.string() }));
    expect(List.parse({ items: [{ id: "a" }], next_cursor: null })).toEqual({
      items: [{ id: "a" }],
      next_cursor: null,
    });
    expect(List.safeParse({ items: [], next_cursor: null, total: -1 }).success).toBe(false);
  });

  it("parses one or repeated filter values to an array", () => {
    const status = repeated(z.enum(["todo", "blocked"]));
    expect(status.parse("todo")).toEqual(["todo"]);
    expect(status.parse(["todo", "blocked"])).toEqual(["todo", "blocked"]);
    expect(status.safeParse(["done"]).success).toBe(false);
  });

  it("accepts sort fields with an optional leading minus", () => {
    const sort = sortBy(["title", "due_date"]);
    expect(sort.parse("-due_date")).toBe("-due_date");
    expect(sort.safeParse("priority").success).toBe(false);
    expect(parseSort("-due_date")).toEqual({ field: "due_date", direction: "desc" });
    expect(parseSort("title")).toEqual({ field: "title", direction: "asc" });
  });
});

describe("buildPath", () => {
  it("fills and encodes path parameters", () => {
    expect(buildPath("/api/tasks/:taskId/comments", { taskId: "a/b" })).toBe("/api/tasks/a%2Fb/comments");
    expect(buildPath("/health")).toBe("/health");
  });
});
