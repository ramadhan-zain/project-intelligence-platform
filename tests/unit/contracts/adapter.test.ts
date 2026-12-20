// Adapter contract (T-011, FR-3.1 – FR-3.5, FR-3.9, FR-3.11, FR-3.12; docs/fsd/adapter-contract.md).
import {
  ADAPTER_OPERATIONS,
  adapterOperationsFor,
  CanonicalDocument,
  CanonicalTask,
  DOCUMENT_CATEGORIES,
  IntakeEvent,
  normalizeDocumentCategory,
  parseProjectSyncConfig,
} from "@pip/contracts";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// Source §4.3, verbatim.
const SOURCE_EXAMPLE = `
version: 1

platform:
  project_id: project_123
  integration_id: integration_456

repository:
  name: hongqi-platform
  default_branch: main

synchronization:
  mode: push
  events:
    - git.push
    - git.pull_request
    - task.updated
    - documentation.updated

tasks:
  source: markdown
  path: BACKLOG.md

  mapping:
    id_pattern: "TASK-\\\\d+"
    title: heading
    description: body
    status:
      pending: todo
      in_progress: in_progress
      completed: done
      blocked: blocked

documentation:
  sources:
    - path: CLAUDE.md
      type: agent_instructions
    - path: docs/architecture.md
      type: architecture
    - path: docs/requirements.md
      type: requirements

decisions:
  path: docs/decisions/

activity:
  include_commits: true
  include_pull_requests: true
`;

const MINIMAL = {
  version: 1,
  platform: { project_id: "p", integration_id: "i" },
  repository: { name: "r", default_branch: "main" },
};

function issues(value: unknown) {
  const result = parseProjectSyncConfig(value);
  return result.success ? [] : result.issues;
}

function issuePaths(value: unknown): string[] {
  return issues(value).map((issue) => issue.path);
}

describe(".project-sync.yaml v1", () => {
  it("parses the source §4.3 example", () => {
    const result = parseProjectSyncConfig(parse(SOURCE_EXAMPLE));
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.tasks?.mapping?.id_pattern).toBe("TASK-\\d+");
    expect(new RegExp(result.data.tasks?.mapping?.id_pattern ?? "").test("TASK-42")).toBe(true);
    expect(result.data.tasks?.mapping?.status).toEqual({
      pending: "todo",
      in_progress: "in_progress",
      completed: "done",
      blocked: "blocked",
    });
    expect(result.data.documentation?.sources).toHaveLength(3);
  });

  it("needs only version, platform and repository", () => {
    expect(parseProjectSyncConfig(MINIMAL).success).toBe(true);
  });

  it("reports a bad status mapping at its path", () => {
    const config = parse(SOURCE_EXAMPLE);
    config.tasks.mapping.status.pending = "waiting";
    expect(issuePaths(config)).toEqual(["tasks.mapping.status.pending"]);
  });

  it("reports an unknown key at its own path", () => {
    const config = parse(SOURCE_EXAMPLE);
    config.tasks.mapping.staus = { pending: "todo" };
    expect(issues(config)).toEqual([{ path: "tasks.mapping.staus", message: "unknown key" }]);
  });

  it("reports array items by index", () => {
    const config = parse(SOURCE_EXAMPLE);
    config.documentation.sources[1] = { type: "architecture" };
    expect(issuePaths(config)).toEqual(["documentation.sources[1].path"]);
  });

  it("reports unknown event types and modes", () => {
    const config = parse(SOURCE_EXAMPLE);
    config.synchronization.mode = "poll";
    config.synchronization.events[2] = "task.moved";
    expect(issuePaths(config)).toEqual(["synchronization.mode", "synchronization.events[2]"]);
  });

  it("rejects an invalid id pattern", () => {
    const config = parse(SOURCE_EXAMPLE);
    config.tasks.mapping.id_pattern = "TASK-(";
    expect(issues(config)).toEqual([
      { path: "tasks.mapping.id_pattern", message: "expected a valid regular expression" },
    ]);
  });

  it("requires a path for markdown and json task sources, and an id pattern for markdown", () => {
    expect(issuePaths({ ...MINIMAL, tasks: { source: "markdown" } })).toEqual([
      "tasks.path",
      "tasks.mapping.id_pattern",
    ]);
    expect(issuePaths({ ...MINIMAL, tasks: { source: "json" } })).toEqual(["tasks.path"]);
    expect(issuePaths({ ...MINIMAL, tasks: { source: "github_issues" } })).toEqual([]);
  });

  it("reports missing required keys and a wrong version", () => {
    expect(issuePaths({ version: 2, platform: { project_id: "p" } })).toEqual([
      "version",
      "platform.integration_id",
      "repository",
    ]);
  });

  it("reports a document that is not a mapping at the root", () => {
    expect(issuePaths("version: 1")).toEqual([""]);
  });
});

describe("document category normalization (FR-3.12)", () => {
  it("keeps every known category as is", () => {
    for (const category of DOCUMENT_CATEGORIES) {
      expect(normalizeDocumentCategory(category)).toEqual({ type: category });
    }
  });

  it("stores an unknown category as custom with metadata.original_type", () => {
    const normalized = normalizeDocumentCategory("runbook");
    expect(normalized).toEqual({ type: "custom", metadata: { original_type: "runbook" } });
    const document = CanonicalDocument.parse({
      external_id: "docs/runbook.md",
      title: "Runbook",
      format: "markdown",
      content: "# Runbook",
      source: {
        repository_id: "9a7b6c5d-4e3f-4a1b-8c2d-3e4f5a6b7c8d",
        path: "docs/runbook.md",
        branch: "main",
        commit_sha: "a".repeat(40),
      },
      updated_at: "2026-12-20T10:00:00Z",
      ...normalized,
    });
    expect(document.type).toBe("custom");
    expect(document.metadata).toEqual({ original_type: "runbook" });
  });
});

describe("config-less adapters (FR-3.4)", () => {
  it("delivers a task in an envelope without any config file", () => {
    const event = {
      event_id: "evt-1",
      event_type: "task.created",
      schema_version: 1,
      organization_id: "6f1c2f4e-3d1a-4b7e-9c2a-1e5f8a9b0c1d",
      project_id: "0b8e4c7a-2f6d-4e1b-8a3c-5d9f1e2a3b4c",
      repository_id: "9a7b6c5d-4e3f-4a1b-8c2d-3e4f5a6b7c8d",
      source: { type: "repository_adapter", name: "custom-script", adapter_version: "0.1.0" },
      entity: { type: "task", external_id: "JIRA-7" },
      occurred_at: "2026-12-20T10:00:00Z",
      sequence: 1,
      payload: {
        external_id: "JIRA-7",
        title: "Import from a script",
        status: "todo",
        source: { type: "custom_script", reference: "JIRA-7" },
        updated_at: "2026-12-20T10:00:00Z",
      },
    };
    expect(IntakeEvent.safeParse(event).success).toBe(true);
    expect(CanonicalTask.safeParse(event.payload).success).toBe(true);
  });

  it("names no config field in the canonical schemas", () => {
    const fields = [...Object.keys(CanonicalTask.shape), ...Object.keys(CanonicalDocument.shape)];
    for (const key of ["platform", "integration_id", "synchronization", "mapping", "config"]) {
      expect(fields).not.toContain(key);
    }
  });
});

describe("logical operations (FR-3.5)", () => {
  it("has the nine operations of the contract", () => {
    expect(ADAPTER_OPERATIONS).toHaveLength(9);
  });

  it("lets a push adapter skip discovery and pull reads", () => {
    expect(adapterOperationsFor("push")).toEqual([
      "normalize",
      "publishEvent",
      "resolveReference",
      "healthCheck",
    ]);
    expect(adapterOperationsFor("pull")).not.toContain("publishEvent");
    expect(adapterOperationsFor("hybrid")).toEqual(
      ADAPTER_OPERATIONS.filter((op) => op !== "getRequirements" && op !== "getDecisions"),
    );
  });
});
