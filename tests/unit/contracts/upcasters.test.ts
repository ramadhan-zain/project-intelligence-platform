// Schema version compatibility (T-057; FR-9.15, FR-3.21, FR-3.18; OQ-123).
import {
  ADAPTER_COMPATIBILITY,
  adapterVersionProblem,
  compareVersions,
  currentSchemaVersion,
  EVENT_PAYLOAD_SCHEMAS,
  IntakeEvent,
  missingUpcasters,
  type SchemaRegistry,
  TaskCreatedPayloadV1,
  upcastPayload,
} from "@pip/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const v1Task = {
  external_id: "TASK-1",
  title: "Sign-in",
  status: "todo",
  labels: ["auth"],
  source: { type: "markdown", path: "BACKLOG.md", reference: "BACKLOG.md#task-1" },
  updated_at: "2026-12-22T10:00:00Z",
};

// A synthetic v2 of `task.created`: `labels` becomes `tags`, and `estimate` is new and required.
const TaskCreatedPayloadV2 = TaskCreatedPayloadV1.omit({ labels: true }).extend({
  tags: z.array(z.string()),
  estimate: z.number().nullable(),
});
const withV2: SchemaRegistry = {
  schemas: { ...EVENT_PAYLOAD_SCHEMAS, "task.created": { 1: TaskCreatedPayloadV1, 2: TaskCreatedPayloadV2 } },
  upcasters: {
    "task.created": {
      1: ({ labels, ...rest }) => ({ ...rest, tags: labels ?? [], estimate: null }),
    },
  },
};

describe("upcastPayload with a synthetic v2 (FR-9.15)", () => {
  it("accepts a v1 payload after v2 is introduced and applies it as v2", () => {
    expect(currentSchemaVersion("task.created", withV2)).toBe(2);
    const result = upcastPayload("task.created", 1, v1Task, withV2);
    expect(result).toEqual({
      success: true,
      schemaVersion: 2,
      payload: {
        external_id: "TASK-1",
        title: "Sign-in",
        status: "todo",
        tags: ["auth"],
        estimate: null,
        source: v1Task.source,
        updated_at: v1Task.updated_at,
      },
    });
    expect(v1Task.labels).toEqual(["auth"]);
  });

  it("passes a v2 payload through", () => {
    const v2 = { ...v1Task, labels: undefined, tags: [], estimate: 3 };
    const result = upcastPayload("task.created", 2, v2, withV2);
    expect(result).toMatchObject({ success: true, schemaVersion: 2, payload: { estimate: 3 } });
  });

  it("refuses unknown versions and invalid payloads with a reason", () => {
    expect(upcastPayload("task.created", 3, v1Task, withV2)).toMatchObject({
      success: false,
      reason: "unsupported_schema_version",
    });
    expect(upcastPayload("task.created", 1, { ...v1Task, title: "" }, withV2)).toMatchObject({
      success: false,
      reason: "invalid_payload",
      message: expect.stringContaining("task.created v1: title"),
    });
  });

  it("refuses an upcast whose output is not a valid next version", () => {
    const broken: SchemaRegistry = {
      ...withV2,
      upcasters: { "task.created": { 1: (payload) => ({ ...payload }) } },
    };
    expect(upcastPayload("task.created", 1, v1Task, broken)).toMatchObject({
      success: false,
      reason: "invalid_payload",
      message: expect.stringContaining("task.created v2"),
    });
  });

  it("refuses an older version without an upcaster, and the guard names it", () => {
    const gap: SchemaRegistry = { ...withV2, upcasters: {} };
    expect(upcastPayload("task.created", 1, v1Task, gap)).toMatchObject({
      success: false,
      reason: "unsupported_schema_version",
      message: "no upcaster from task.created v1 to v2",
    });
    expect(missingUpcasters(gap)).toEqual(["task.created v1"]);
    expect(missingUpcasters(withV2)).toEqual([]);
  });

  it("reports no current version for a type without schemas", () => {
    const empty: SchemaRegistry = { schemas: {}, upcasters: {} };
    expect(currentSchemaVersion("task.created", empty)).toBeUndefined();
    expect(upcastPayload("task.created", 1, v1Task, empty)).toMatchObject({ success: false });
  });
});

describe("the platform registry", () => {
  it("has an upcaster for every older version of every event type", () => {
    expect(missingUpcasters()).toEqual([]);
  });

  it("applies today's v1 payloads unchanged", () => {
    expect(upcastPayload("task.created", 1, v1Task)).toEqual({
      success: true,
      schemaVersion: 1,
      payload: v1Task,
    });
  });
});

describe("adapter versions (FR-3.18, FR-3.21)", () => {
  const table = { "pip-sync": { min: "0.3.0", below: "1.0.0" } };

  it("accepts a platform-distributed adapter in range and any version of other adapters", () => {
    expect(adapterVersionProblem("pip-sync", "0.3.0", table)).toBeUndefined();
    expect(adapterVersionProblem("pip-sync", "0.9.9", table)).toBeUndefined();
    expect(adapterVersionProblem("custom-script", "0.0.1", table)).toBeUndefined();
    expect(adapterVersionProblem("custom-script", undefined, table)).toBeUndefined();
    expect(adapterVersionProblem("toString", "1.0.0", table)).toBeUndefined();
  });

  it("refuses an unsupported version with a message naming the supported range, not a missing one", () => {
    expect(adapterVersionProblem("pip-sync", "0.2.9", table)).toBe(
      "pip-sync 0.2.9 is not supported by this platform version (supported: >= 0.3.0 and < 1.0.0); upgrade the adapter",
    );
    expect(adapterVersionProblem("pip-sync", "1.0.0", table)).toContain("not supported");
    expect(adapterVersionProblem("pip-sync", "0.3.0-rc.1", table)).toContain("not supported");
    expect(adapterVersionProblem("pip-sync", undefined, table)).toBeUndefined();
  });

  it("orders semantic versions", () => {
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
    expect(compareVersions("1.10.0", "1.9.0")).toBe(1);
    expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBe(-1);
    expect(compareVersions("1.0.0", "1.0.0-rc.1")).toBe(1);
    expect(compareVersions("1.0.0-alpha", "1.0.0-beta")).toBe(-1);
    expect(compareVersions("1.0.0-beta", "1.0.0-alpha")).toBe(1);
    expect(compareVersions("1.0.0+build.5", "1.0.0")).toBe(0);
  });

  it("intake refuses an event from an unsupported pip-sync at source.adapter_version", () => {
    const event = {
      event_id: "evt-1",
      event_type: "task.created",
      schema_version: 1,
      organization_id: "6f1c2f4e-3d1a-4b7e-9c2a-1e5f8a9b0c1d",
      project_id: "0b8e4c7a-2f6d-4e1b-8a3c-5d9f1e2a3b4c",
      repository_id: null,
      source: { type: "cli", name: "pip-sync", adapter_version: "1.0.0" },
      entity: { type: "task", external_id: "TASK-1" },
      occurred_at: "2026-12-22T10:00:00Z",
      payload: v1Task,
    };
    const refused = IntakeEvent.safeParse(event);
    expect(refused.success).toBe(false);
    expect(refused.error?.issues.map((i) => [i.path.join("."), i.message])).toEqual([
      [
        "source.adapter_version",
        `pip-sync 1.0.0 is not supported by this platform version (supported: >= ${ADAPTER_COMPATIBILITY["pip-sync"]?.min} and < 1.0.0); upgrade the adapter`,
      ],
    ]);
    const accepted = { ...event, source: { ...event.source, adapter_version: "0.2.0" } };
    expect(IntakeEvent.safeParse(accepted).success).toBe(true);
  });
});
