// Event envelope and payload schemas (T-010, FR-9.2, FR-9.15, OQ-104 – OQ-106).
import {
  CanonicalDocument,
  EVENT_ENTITY_TYPES,
  EVENT_PAYLOAD_SCHEMAS,
  EVENT_SOURCE_TYPES,
  EVENT_TYPES,
  EventEnvelope,
  IntakeEvent,
  MAX_EVENT_BATCH,
  parseEventIntakeBody,
  payloadSchemaFor,
  supportedSchemaVersions,
} from "@pip/contracts";
import * as db from "@pip/db";
import { ENTITY_TYPES, SOURCE_TYPES } from "@pip/domain";
import { describe, expect, it } from "vitest";

const ORG = "6f1c2f4e-3d1a-4b7e-9c2a-1e5f8a9b0c1d";
const PROJECT = "0b8e4c7a-2f6d-4e1b-8a3c-5d9f1e2a3b4c";
const REPO = "9a7b6c5d-4e3f-4a1b-8c2d-3e4f5a6b7c8d";
const SHA = "a".repeat(40);
const SHA2 = "b".repeat(40);
const NOW = "2026-12-18T10:00:00Z";

function envelope(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event_id: "evt-1",
    event_type: "task.created",
    schema_version: 1,
    organization_id: ORG,
    project_id: PROJECT,
    repository_id: REPO,
    source: { type: "repository_adapter", name: "markdown-adapter", adapter_version: "1.2.0" },
    entity: { type: "task", external_id: "TASK-1" },
    occurred_at: NOW,
    sequence: 3,
    payload: {
      external_id: "TASK-1",
      title: "Write the envelope",
      status: "in_progress",
      original_status: "Doing",
      priority: "high",
      type: "task",
      labels: ["contracts"],
      source: { type: "markdown", path: "BACKLOG.md", reference: "#task-1" },
      relationships: { requirement_ids: ["REQ-1"], parent_task_id: null },
      updated_at: NOW,
    },
    ...overrides,
  };
}

function issuePaths(result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }): string[] {
  return (result.error?.issues ?? []).map((i) => i.path.join("."));
}

/** One valid v1 payload per event type. */
const VALID_PAYLOADS: Record<(typeof EVENT_TYPES)[number], Record<string, unknown>> = {
  "task.created": envelope().payload as Record<string, unknown>,
  "task.updated": { status: "done" },
  "task.deleted": {},
  "documentation.updated": {
    external_id: "docs/architecture.md",
    title: "Architecture",
    type: "architecture",
    format: "markdown",
    content: "# Architecture",
    source: { repository_id: REPO, path: "docs/architecture.md", branch: "main", commit_sha: SHA },
    updated_at: NOW,
  },
  "documentation.deleted": { path: "docs/old.md" },
  "decision.published": {
    title: "Use PostgreSQL",
    context: "Need a source of truth",
    decision: "PostgreSQL",
    consequences: "Redis for queues only",
    source: { type: "markdown", path: "docs/adr/0001.md", reference: "0001" },
  },
  "progress.published": { task_external_id: "TASK-1", summary: "Half done", status: "in_progress" },
  "implementation.summary": {
    task_external_id: "TASK-1",
    summary: "Added the envelope",
    changed_files: ["packages/contracts/src/events/envelope.ts"],
    pull_request: 24,
    commits: [SHA],
  },
  "git.repository_connected": {
    provider: "github",
    external_id: "123456",
    full_name: "acme/app",
    default_branch: "main",
  },
  "git.branch_created": { name: "feat/TASK-1-envelope" },
  "git.push": { ref: "refs/heads/main", before: SHA, after: SHA2, commits: [SHA2] },
  "git.commit_created": {
    sha: SHA2,
    message: "TASK-1 add envelope",
    author: { name: "Dev", email: "dev@example.com", login: "dev" },
    committed_at: NOW,
    branch: "main",
    changed_files: ["a.ts"],
  },
  "git.pull_request": {
    action: "merged",
    number: 24,
    title: "TASK-1 envelope",
    body: null,
    head_branch: "feat/TASK-1",
    base_branch: "main",
    url: "https://github.com/acme/app/pull/24",
    merged_at: NOW,
    merge_commit_sha: SHA2,
  },
  "git.release": {
    tag: "v1.0.0",
    name: null,
    published_at: NOW,
    target_commitish: "main",
    url: "https://github.com/acme/app/releases/tag/v1.0.0",
  },
};

describe("event envelope (FR-9.2)", () => {
  it("accepts an envelope with every field of the contract", () => {
    expect(EventEnvelope.safeParse(envelope()).success).toBe(true);
  });

  it("accepts an envelope without the optional fields", () => {
    const { sequence: _s, ...rest } = envelope({
      repository_id: undefined,
      source: { type: "agent", name: "claude-code" },
      event_type: "progress.published",
      payload: { summary: "Started" },
    });
    expect(EventEnvelope.safeParse(rest).success).toBe(true);
  });

  it.each([
    "event_id",
    "event_type",
    "schema_version",
    "organization_id",
    "project_id",
    "source",
    "entity",
    "occurred_at",
    "payload",
  ])("requires %s", (field) => {
    const raw = envelope();
    delete raw[field];
    expect(issuePaths(EventEnvelope.safeParse(raw))).toContain(field);
  });

  it("rejects an unknown event_type", () => {
    expect(issuePaths(EventEnvelope.safeParse(envelope({ event_type: "task.archived" })))).toEqual([
      "event_type",
    ]);
  });

  it.each([
    ["event_id", ""],
    ["event_id", "x".repeat(201)],
    ["schema_version", 0],
    ["schema_version", 1.5],
    ["organization_id", "org-1"],
    ["project_id", "not-a-uuid"],
    ["occurred_at", "2026-12-18 10:00"],
    ["occurred_at", "2026-12-18T10:00:00"],
    ["sequence", -1],
    ["payload", []],
    ["payload", "text"],
  ])("rejects %s = %j", (field, value) => {
    expect(issuePaths(EventEnvelope.safeParse(envelope({ [field]: value })))).toContain(field);
  });

  it("rejects unknown top-level keys (OQ-106)", () => {
    expect(issuePaths(EventEnvelope.safeParse(envelope({ actor: "me" })))).toEqual([""]);
  });

  it("rejects the platform source type and an unknown entity type", () => {
    const platform = envelope({ source: { type: "platform", name: "pip" } });
    expect(issuePaths(EventEnvelope.safeParse(platform))).toContain("source.type");
    const entity = envelope({ entity: { type: "epic", external_id: "E-1" } });
    expect(issuePaths(EventEnvelope.safeParse(entity))).toContain("entity.type");
  });

  it("checks adapter_version as a semantic version (FR-3.18)", () => {
    const bad = envelope({ source: { type: "cli", name: "pip-sync", adapter_version: "latest" } });
    expect(issuePaths(EventEnvelope.safeParse(bad))).toContain("source.adapter_version");
    const pre = envelope({ source: { type: "cli", name: "pip-sync", adapter_version: "2.0.0-rc.1" } });
    expect(EventEnvelope.safeParse(pre).success).toBe(true);
  });

  it("requires repository_id for git.* and repository adapter events", () => {
    const git = envelope({
      event_type: "git.branch_created",
      source: { type: "git_provider", name: "github" },
      repository_id: null,
    });
    expect(issuePaths(EventEnvelope.safeParse(git))).toEqual(["repository_id"]);
    expect(issuePaths(EventEnvelope.safeParse(envelope({ repository_id: undefined })))).toEqual([
      "repository_id",
    ]);
    const cli = envelope({ source: { type: "cli", name: "pip-sync" }, repository_id: undefined });
    expect(EventEnvelope.safeParse(cli).success).toBe(true);
  });

  it("matches the values stored by @pip/db and resolved by @pip/domain", () => {
    expect([...EVENT_SOURCE_TYPES, "platform"]).toEqual(db.EVENT_SOURCE_TYPES);
    expect(SOURCE_TYPES).toEqual(db.EVENT_SOURCE_TYPES);
    expect(EVENT_ENTITY_TYPES).toEqual(ENTITY_TYPES);
  });
});

describe("payloads by (event_type, schema_version) (FR-9.15)", () => {
  it("registers a v1 payload for every event type", () => {
    for (const type of EVENT_TYPES) {
      expect(supportedSchemaVersions(type)).toEqual([1]);
      expect(payloadSchemaFor(type, 1)).toBe(EVENT_PAYLOAD_SCHEMAS[type][1]);
    }
  });

  it.each(EVENT_TYPES)("accepts a valid %s v1 event", (type) => {
    const result = IntakeEvent.safeParse(
      envelope({
        event_type: type,
        source: { type: type.startsWith("git.") ? "git_provider" : "repository_adapter", name: "src" },
        payload: VALID_PAYLOADS[type],
      }),
    );
    expect(result.error?.issues).toBeUndefined();
  });

  it("fails an unsupported version with a clear issue at schema_version", () => {
    const result = IntakeEvent.safeParse(envelope({ schema_version: 2 }));
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ["schema_version"],
        message: "unsupported schema_version 2 for task.created (supported: 1)",
      }),
    ]);
  });

  it("reports payload issues under payload.<path>", () => {
    const payload = { ...VALID_PAYLOADS["task.created"], status: "doing", source: { type: "markdown" } };
    expect(issuePaths(IntakeEvent.safeParse(envelope({ payload })))).toEqual([
      "payload.status",
      "payload.source.reference",
    ]);
  });

  it("does not check the payload when the envelope is invalid", () => {
    expect(issuePaths(IntakeEvent.safeParse(envelope({ project_id: "x", payload: {} })))).toEqual([
      "project_id",
    ]);
  });

  it("keeps unknown payload keys as received (OQ-106)", () => {
    const payload = { ...VALID_PAYLOADS["task.created"], estimate: 3 };
    const result = IntakeEvent.safeParse(envelope({ payload }));
    expect(result.data?.payload).toEqual(payload);
  });

  it("allows a partial task.updated but not an empty task.created", () => {
    expect(IntakeEvent.safeParse(envelope({ event_type: "task.updated", payload: {} })).success).toBe(true);
    expect(IntakeEvent.safeParse(envelope({ payload: {} })).success).toBe(false);
  });

  it("does not take a platform-assigned version from a source document (OQ-106)", () => {
    const doc = VALID_PAYLOADS["documentation.updated"];
    expect(CanonicalDocument.safeParse(doc).success).toBe(true);
    expect(Object.keys(CanonicalDocument.shape)).not.toContain("version");
    const badSha = { ...doc, source: { ...(doc.source as object), commit_sha: "ABC" } };
    expect(issuePaths(CanonicalDocument.safeParse(badSha))).toEqual(["source.commit_sha"]);
  });

  it.each([
    ["git.pull_request", { ...VALID_PAYLOADS["git.pull_request"], action: "reopened" }, "payload.action"],
    ["git.push", { ...VALID_PAYLOADS["git.push"], after: "HEAD" }, "payload.after"],
    [
      "implementation.summary",
      { ...VALID_PAYLOADS["implementation.summary"], pull_request: 0 },
      "payload.pull_request",
    ],
    [
      "git.commit_created",
      { ...VALID_PAYLOADS["git.commit_created"], changed_files: undefined },
      "payload.changed_files",
    ],
  ] as const)("rejects an invalid %s payload", (type, payload, path) => {
    const raw = envelope({ event_type: type, source: { type: "agent", name: "x" }, payload });
    expect(issuePaths(IntakeEvent.safeParse(raw))).toContain(path);
  });
});

describe("intake body", () => {
  it("takes one envelope", () => {
    const result = parseEventIntakeBody(envelope());
    expect(result.success && result.data).toHaveLength(1);
  });

  it(`takes a batch of 1 to ${MAX_EVENT_BATCH} envelopes`, () => {
    const events = Array.from({ length: MAX_EVENT_BATCH }, (_, i) => envelope({ event_id: `evt-${i}` }));
    const result = parseEventIntakeBody({ events });
    expect(result.success && result.data).toHaveLength(MAX_EVENT_BATCH);
    expect(parseEventIntakeBody({ events: [] }).success).toBe(false);
    expect(parseEventIntakeBody({ events: [...events, envelope()] }).success).toBe(false);
  });

  it("names the failing event of a batch", () => {
    const result = parseEventIntakeBody({ events: [envelope(), envelope({ event_type: "nope" })] });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues.map((i) => i.path.join("."))).toEqual(["events.1.event_type"]);
  });

  it("rejects a body that is neither", () => {
    expect(parseEventIntakeBody(null).success).toBe(false);
    expect(parseEventIntakeBody([envelope()]).success).toBe(false);
  });
});
