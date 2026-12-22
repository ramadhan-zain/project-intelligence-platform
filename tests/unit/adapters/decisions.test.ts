// Built-in decisions discovery (T-048; FR-3.5, FR-2.5; OQ-122).
import { DecisionPublishedPayloadV1 } from "@pip/contracts";
import { type DecisionsInput, discoverDecisions, parseDecision } from "@pip/worker/adapters/decisions";
import { describe, expect, it, vi } from "vitest";

const commitSha = "b".repeat(40);

const NYGARD = `# 2. Use PostgreSQL as the source of truth

Status: Accepted
Deciders: Platform team

## Context

We need transactions and row-level security.

## Decision

PostgreSQL holds every record; Redis only queues.

## Consequences

Backups cover all state.
`;

const MADR = `# Queue library

## Status

Superseded by ADR-0007

## Context and Problem Statement

Jobs need retries.

## Considered Options

- BullMQ
- pg-boss

## Decision Outcome

Chosen option: BullMQ.

### Consequences

Needs Redis.
`;

const FREE_FORM = `# Tabs, not spaces

We indent with tabs.
**Author:** Sam

## Background

Editors disagree.
`;

function setup(files: Record<string, string>, extra: Partial<DecisionsInput> = {}) {
  const read = vi.fn(async (path: string) => {
    const content = files[path];
    if (content === undefined) throw new Error(`no file ${path}`);
    return content;
  });
  const input: DecisionsInput = {
    commitSha,
    files: Object.keys(files).map((path) => ({ path, blob_sha: `sha-${path}` })),
    read,
    ...extra,
  };
  return { input, read };
}

describe("standard ADR headings", () => {
  it("reads title, context, decision, consequences, status and author of a Nygard ADR", () => {
    expect(parseDecision(NYGARD, "docs/adr/0002-postgres.md")).toEqual({
      title: "2. Use PostgreSQL as the source of truth",
      context: "We need transactions and row-level security.",
      decision: "PostgreSQL holds every record; Redis only queues.",
      consequences: "Backups cover all state.",
      original_status: "Accepted",
      author_name: "Platform team",
      layout: "standard",
    });
  });

  it("reads MADR sections and leaves the other sections out", () => {
    expect(parseDecision(MADR, "adr/queue.md")).toEqual({
      title: "Queue library",
      context: "Jobs need retries.",
      decision: "Chosen option: BullMQ.",
      consequences: "Needs Redis.",
      original_status: "Superseded by ADR-0007",
      layout: "standard",
    });
  });
});

describe("free-form files", () => {
  it("store the whole body as the decision", () => {
    expect(parseDecision(FREE_FORM, "docs/adr/tabs.md")).toEqual({
      title: "Tabs, not spaces",
      context: "",
      decision: "We indent with tabs.\n\n## Background\n\nEditors disagree.",
      consequences: "",
      author_name: "Sam",
      layout: "free_form",
    });
  });

  it("take the file name as title when there is no heading", () => {
    expect(parseDecision("Just do it.", "decisions/use-tabs.md")).toMatchObject({
      title: "use-tabs",
      decision: "Just do it.",
      layout: "free_form",
    });
  });
});

describe("discoverDecisions", () => {
  it("reads the configured folder into decision.published records with source references", async () => {
    const { input } = setup(
      {
        "architecture/decisions/0002-postgres.md": NYGARD,
        "architecture/decisions/queue.md": MADR,
        "architecture/decisions/README.md": "# Decisions index",
        "architecture/decisions/template.md": "# Title\n## Decision\n",
        "architecture/decisions/old/0001.md": NYGARD,
        "architecture/decisions/diagram.png": "binary",
        "docs/adr/ignored.md": NYGARD,
      },
      { path: "./architecture/decisions/" },
    );
    const result = await discoverDecisions(input);
    expect(result.decisions.map((d) => [d.external_id, d.layout, d.original_status])).toEqual([
      ["architecture/decisions/0002-postgres.md", "standard", "Accepted"],
      ["architecture/decisions/queue.md", "standard", "Superseded by ADR-0007"],
    ]);
    const first = result.decisions[0];
    expect(DecisionPublishedPayloadV1.safeParse(first).success).toBe(true);
    expect(first).toMatchObject({
      source: {
        type: "markdown",
        path: "architecture/decisions/0002-postgres.md",
        reference: "architecture/decisions/0002-postgres.md",
      },
      blob_sha: "sha-architecture/decisions/0002-postgres.md",
      commit_sha: commitSha,
    });
    expect(result.diagnostics).toEqual([]);
  });

  it("falls back to a conventional ADR folder without decisions.path", async () => {
    const { input } = setup({ "docs/decisions/a.md": FREE_FORM, "adr/b.md": NYGARD });
    const result = await discoverDecisions(input);
    expect(result.decisions.map((d) => d.external_id)).toEqual(["docs/decisions/a.md"]);
  });

  it("yields nothing for a repository without decisions", async () => {
    const { input } = setup({ "README.md": "# R" });
    expect(await discoverDecisions(input)).toEqual({
      decisions: [],
      unchanged: [],
      superseded: [],
      diagnostics: [],
    });
  });

  it("warns when the configured folder is missing", async () => {
    const { input } = setup({ "adr/a.md": NYGARD }, { path: "docs/adr" });
    const result = await discoverDecisions(input);
    expect(result.decisions).toEqual([]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "folder_not_found", severity: "warning", path: "docs/adr" }),
    ]);
  });

  it("does not read a file whose blob sha is unchanged", async () => {
    const { input, read } = setup({ "adr/a.md": NYGARD, "adr/b.md": MADR });
    const result = await discoverDecisions({ ...input, known: { "adr/a.md": "sha-adr/a.md" } });
    expect(result.unchanged).toEqual(["adr/a.md"]);
    expect(result.decisions.map((d) => d.external_id)).toEqual(["adr/b.md"]);
    expect(read.mock.calls).toEqual([["adr/b.md"]]);
  });

  it("marks a decision whose file was removed as superseded, never deleted", async () => {
    const { input } = setup({ "adr/a.md": NYGARD });
    const result = await discoverDecisions({
      ...input,
      known: { "adr/a.md": "sha-adr/a.md", "adr/gone.md": "old", "adr/also-gone.md": "old" },
    });
    expect(result.superseded).toEqual([
      { external_id: "adr/also-gone.md", path: "adr/also-gone.md", reason: "source_removed" },
      { external_id: "adr/gone.md", path: "adr/gone.md", reason: "source_removed" },
    ]);
    expect(result).not.toHaveProperty("deleted");
  });

  it("reports unreadable and empty or oversized files and goes on", async () => {
    const { input } = setup({
      "adr/empty.md": "# Only a title\n",
      "adr/big.md": `# Big\n${"x".repeat(50_001)}`,
      "adr/ok.md": NYGARD,
    });
    const files = [...input.files, { path: "adr/missing.md", blob_sha: "m" }];
    const result = await discoverDecisions({
      ...input,
      files,
      read: async (path) => {
        if (path === "adr/missing.md") throw "gone";
        return input.read(path);
      },
    });
    expect(result.decisions.map((d) => d.external_id)).toEqual(["adr/ok.md"]);
    expect(result.diagnostics.map((d) => [d.code, d.path])).toEqual([
      ["invalid_decision", "adr/empty.md"],
      ["invalid_decision", "adr/big.md"],
      ["unreadable", "adr/missing.md"],
    ]);
    expect(result.diagnostics[0]?.message).toBe("the file has no decision text");
    expect(result.diagnostics[1]?.message).toContain("decision");
  });
});
