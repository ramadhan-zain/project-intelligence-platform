// Built-in documentation discovery (T-047; FR-3.14, FR-3.11, FR-3.12, AC-4; OQ-121).
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { CanonicalDocument, parseProjectSyncConfig } from "@pip/contracts";
import {
  type DocsDiscoveryInput,
  type DocsDiscoveryResult,
  discoverDocuments,
  globToRegExp,
  type RepositoryFile,
} from "@pip/worker/adapters/docs-discovery";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";

const root = new URL("../../fixtures/repos/", import.meta.url);
const commitSha = "a".repeat(40);
const repositoryId = randomUUID();

/** The fixture as a tree at one commit: paths, Git blob ids and a reader. */
function tree(repo: string) {
  const dir = fileURLToPath(new URL(repo, root));
  const contents = new Map<string, string>();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    contents.set(relative(dir, full).split("\\").join("/"), readFileSync(full, "utf8"));
  }
  const files: RepositoryFile[] = [...contents].map(([path, content]) => ({
    path,
    blob_sha: blobSha(content),
  }));
  return { contents, files: files.sort((a, b) => a.path.localeCompare(b.path)) };
}

function blobSha(content: string): string {
  const bytes = Buffer.from(content);
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

function input(
  contents: Map<string, string>,
  files: RepositoryFile[],
  extra: Partial<DocsDiscoveryInput> = {},
): DocsDiscoveryInput {
  return {
    repositoryId,
    branch: "main",
    commitSha,
    updatedAt: "2026-12-22T10:00:00Z",
    files,
    read: async (path) => {
      const content = contents.get(path);
      if (content === undefined) throw new Error(`no file ${path}`);
      return content;
    },
    ...extra,
  };
}

const types = (docs: CanonicalDocument[]) =>
  docs.map((d) => [d.source.path, d.type, d.metadata?.discovered_by]);

describe("repo-a: configured paths (AC-4)", () => {
  const { contents, files } = tree("repo-a");
  const config = parseProjectSyncConfig(parse(contents.get(".project-sync.yaml") ?? ""));
  if (!config.success) throw new Error("fixture config is invalid");
  let result: DocsDiscoveryResult;
  beforeAll(async () => {
    result = await discoverDocuments(
      input(contents, files, { documentation: config.data.documentation, tasks: config.data.tasks }),
    );
  });

  it("yields the configured documents with their categories, including architecture and agent instructions", () => {
    expect(types(result.documents)).toEqual([
      ["CLAUDE.md", "agent_instructions", "configuration"],
      ["docs/architecture.md", "architecture", "configuration"],
      ["docs/requirements.md", "requirements", "configuration"],
    ]);
    expect(result.diagnostics).toEqual([]);
    expect(result.task_sources).toEqual([]);
  });

  it("delivers canonical documents with title, format, source commit and blob sha (FR-3.11)", () => {
    const doc = result.documents[0];
    expect(CanonicalDocument.safeParse(doc).success).toBe(true);
    expect(doc).toMatchObject({
      external_id: "CLAUDE.md",
      title: "Repository A — agent instructions",
      format: "markdown",
      content: contents.get("CLAUDE.md"),
      source: { repository_id: repositoryId, path: "CLAUDE.md", branch: "main", commit_sha: commitSha },
      metadata: { blob_sha: blobSha(contents.get("CLAUDE.md") ?? ""), discovered_by: "configuration" },
      updated_at: "2026-12-22T10:00:00Z",
    });
  });
});

describe("repo-b: conventions only (AC-4)", () => {
  const { contents, files } = tree("repo-b");
  let result: DocsDiscoveryResult;
  beforeAll(async () => {
    result = await discoverDocuments(input(contents, files));
  });

  it("yields architecture, specification and agent-instruction documents without a configuration", () => {
    expect(types(result.documents)).toEqual([
      ["AGENTS.md", "agent_instructions", "convention"],
      ["documentation/specifications.md", "specification", "convention"],
      ["documentation/system-design.md", "architecture", "convention"],
    ]);
    expect(result.documents.find((d) => d.type === "architecture")?.title).toBe("System design");
    expect(result.diagnostics).toEqual([]);
  });

  it("reports TASKS.md as a task source candidate, not parsed", () => {
    expect(result.task_sources).toEqual([{ path: "TASKS.md", configured: false }]);
  });
});

describe("unknown document types (FR-3.12)", () => {
  it("are stored as custom with the configured value kept", async () => {
    const contents = new Map([["notes/runbook.md", "Steps."]]);
    const result = await discoverDocuments(
      input(contents, [{ path: "notes/runbook.md", blob_sha: "b1" }], {
        documentation: { sources: [{ path: "notes/*.md", type: "runbook" }] },
      }),
    );
    expect(result.documents[0]).toMatchObject({
      type: "custom",
      title: "runbook",
      metadata: { original_type: "runbook", blob_sha: "b1" },
    });
  });

  it("a configured source without a type takes the convention category, else custom", async () => {
    const contents = new Map([
      ["docs/architecture.md", "# A"],
      ["docs/guide.md", "# G"],
    ]);
    const result = await discoverDocuments(
      input(
        contents,
        [...contents.keys()].map((path) => ({ path, blob_sha: path })),
        { documentation: { sources: [{ path: "docs/**" }] } },
      ),
    );
    expect(types(result.documents)).toEqual([
      ["docs/architecture.md", "architecture", "configuration"],
      ["docs/guide.md", "custom", "configuration"],
    ]);
    expect(result.documents[1]?.metadata).not.toHaveProperty("original_type");
  });
});

describe("unchanged files are not re-versioned", () => {
  it("skips a file whose stored blob sha matches, without reading it", async () => {
    const { contents, files } = tree("repo-b");
    const known = Object.fromEntries(files.map((f) => [f.path, f.blob_sha]));
    const read = vi.fn(async (path: string) => contents.get(path) ?? "");
    known["AGENTS.md"] = "0".repeat(40);
    const result = await discoverDocuments({ ...input(contents, files), known, read });
    expect(result.documents.map((d) => d.source.path)).toEqual(["AGENTS.md"]);
    expect(result.unchanged).toEqual(["documentation/specifications.md", "documentation/system-design.md"]);
    expect(read.mock.calls).toEqual([["AGENTS.md"]]);
  });

  it("reports stored documents that are no longer discovered", async () => {
    const { contents, files } = tree("repo-b");
    const result = await discoverDocuments({
      ...input(contents, files),
      known: { "documentation/old-design.md": "c".repeat(40), "AGENTS.md": "d".repeat(40) },
    });
    expect(result.removed).toEqual(["documentation/old-design.md"]);
  });
});

describe("conventions and diagnostics (OQ-121)", () => {
  const files = (paths: string[]) => paths.map((path) => ({ path, blob_sha: path }));
  const all = (paths: string[], extra: Partial<DocsDiscoveryInput> = {}) =>
    discoverDocuments(input(new Map(paths.map((p) => [p, `# ${p}`])), files(paths), extra));

  it("applies the adapter-contract conventions and skips dependency and hidden folders", async () => {
    const result = await all([
      "README.md",
      "packages/x/README.md",
      "docs/design/architecture-overview.md",
      "src/architecture.md",
      "spec/product-requirements.md",
      "node_modules/pkg/CLAUDE.md",
      ".github/AGENTS.md",
      "apps/web/CLAUDE.md",
      "requirements.txt",
      "docs/BACKLOG.md",
    ]);
    expect(types(result.documents)).toEqual([
      ["README.md", "overview", "convention"],
      ["docs/design/architecture-overview.md", "architecture", "convention"],
      ["spec/product-requirements.md", "requirements", "convention"],
      ["apps/web/CLAUDE.md", "agent_instructions", "convention"],
    ]);
    expect(result.task_sources).toEqual([{ path: "docs/BACKLOG.md", configured: false }]);
  });

  it("does not report task files when tasks are configured", async () => {
    const result = await all(["TASKS.md"], { tasks: { source: "markdown", path: "TASKS.md" } });
    expect(result.task_sources).toEqual([]);
  });

  it("warns about a configured path that matches nothing", async () => {
    const result = await all(["README.md"], { documentation: { sources: [{ path: "docs/missing.md" }] } });
    expect(result.documents).toEqual([]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "source_not_found", severity: "warning", path: "docs/missing.md" }),
    ]);
  });

  it("keeps the first configured type of a file matched twice", async () => {
    const result = await all(["docs/a.md"], {
      documentation: {
        sources: [
          { path: "docs/a.md", type: "testing" },
          { path: "docs/*.md", type: "deployment" },
        ],
      },
    });
    expect(result.documents.map((d) => d.type)).toEqual(["testing"]);
  });

  it("reports a file it cannot read or that the canonical schema refuses, and goes on", async () => {
    const contents = new Map([["CLAUDE.md", "x".repeat(5_000_001)]]);
    const result = await discoverDocuments(
      input(contents, files(["AGENTS.md", "CLAUDE.md", "README.md"]), {
        read: async (path) => {
          if (path === "AGENTS.md") throw new Error("blob missing");
          if (path === "README.md") throw "gone";
          return contents.get(path) ?? "";
        },
      }),
    );
    expect(result.documents).toEqual([]);
    expect(result.diagnostics.map((d) => [d.code, d.path, d.severity])).toEqual([
      ["unreadable", "AGENTS.md", "error"],
      ["invalid_document", "CLAUDE.md", "error"],
      ["unreadable", "README.md", "error"],
    ]);
    expect(result.diagnostics[0]?.message).toContain("blob missing");
  });

  it("derives format from the extension and title from the file name without a heading", async () => {
    const contents = new Map([
      ["docs/api.json", "{}"],
      ["docs/notes.txt", "plain"],
    ]);
    const result = await discoverDocuments(
      input(contents, files([...contents.keys()]), { documentation: { sources: [{ path: "docs/*" }] } }),
    );
    expect(result.documents.map((d) => [d.format, d.title])).toEqual([
      ["json", "api"],
      ["text", "notes"],
    ]);
  });
});

describe("globToRegExp", () => {
  it.each([
    ["docs/**/*.md", "docs/a.md", true],
    ["docs/**/*.md", "docs/x/y/a.md", true],
    ["docs/*.md", "docs/x/a.md", false],
    ["./CLAUDE.md", "CLAUDE.md", true],
    ["doc?.md", "docs.md", true],
    ["docs/**", "docs/x/a.md", true],
    ["a+b.md", "a+b.md", true],
    ["a+b.md", "aab.md", false],
  ])("%s matches %s: %s", (glob, path, expected) => {
    expect(globToRegExp(glob).test(path)).toBe(expected);
  });
});
