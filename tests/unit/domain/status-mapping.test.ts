// External → canonical task status (T-014, FR-3.10, AC-3, OQ-102).
import { compileStatusMapping, mapStatus, normalizeStatus, StatusMappingError } from "@pip/domain";
import { describe, expect, it } from "vitest";

// Source §4.3 example.
const mapping = compileStatusMapping({
  pending: "todo",
  in_progress: "in_progress",
  completed: "done",
  blocked: "blocked",
});

describe("mapStatus (AC-3)", () => {
  it("maps the source §4.3 example and keeps the original value", () => {
    expect(mapStatus("pending", mapping)).toEqual({ status: "todo", original_status: "pending" });
    expect(mapStatus("completed", mapping)).toEqual({ status: "done", original_status: "completed" });
    expect(mapStatus("blocked", mapping)).toEqual({ status: "blocked", original_status: "blocked" });
  });

  it("finds a key by its normalized form and keeps the value as written", () => {
    expect(mapStatus("  In Progress ", mapping)).toEqual({
      status: "in_progress",
      original_status: "  In Progress ",
    });
    expect(mapStatus("COMPLETED", mapping).status).toBe("done");
  });

  it("passes canonical values without an entry", () => {
    expect(mapStatus("In Review", compileStatusMapping(undefined))).toEqual({
      status: "in_review",
      original_status: "In Review",
    });
  });

  it("falls back to todo with a warning for an unmapped value", () => {
    const result = mapStatus("Waiting for QA", mapping);
    expect(result).toMatchObject({
      status: "todo",
      original_status: "Waiting for QA",
      warning: { code: "unmapped_status", value: "Waiting for QA", fallback: "todo" },
    });
    expect(result.warning?.message).toContain("tasks.mapping.status");
  });

  it("normalizes case, spaces and hyphens", () => {
    expect(normalizeStatus(" In - QA ")).toBe("in_qa");
    expect(normalizeStatus("in-progress")).toBe("in_progress");
  });
});

describe("compileStatusMapping", () => {
  it("refuses mappings that would guess", () => {
    for (const bad of [
      [],
      "x",
      { pending: "waiting" },
      { pending: 3 },
      { Done: "done", done: "cancelled" },
    ]) {
      expect(() => compileStatusMapping(bad)).toThrow(StatusMappingError);
    }
    expect(() => compileStatusMapping({ Done: "done", done: "done" })).not.toThrow();
  });
});
