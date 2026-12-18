// The fixture repositories (T-006) stay what tests/fixtures/repos/README.md says they are.
import { existsSync, readFileSync } from "node:fs";
import { compileStatusMapping, mapStatus } from "@pip/domain";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = new URL("../../fixtures/repos/", import.meta.url);
const path = (p: string) => new URL(p, root);
const read = (p: string) => readFileSync(path(p), "utf8");

describe("repo-a (source §4.1 A, configured)", () => {
  it("has the §4.1 A files and a v1 .project-sync.yaml", () => {
    for (const f of [
      "CLAUDE.md",
      "BACKLOG.md",
      "docs/architecture.md",
      "docs/requirements.md",
      "src/index.ts",
    ]) {
      expect(existsSync(path(`repo-a/${f}`)), f).toBe(true);
    }
    const config = parse(read("repo-a/.project-sync.yaml"));
    expect(config).toMatchObject({ version: 1, tasks: { source: "markdown", path: "BACKLOG.md" } });
  });

  it("maps every BACKLOG status through its mapping, one unmapped value with a warning", () => {
    const config = parse(read("repo-a/.project-sync.yaml"));
    const mapping = compileStatusMapping(config.tasks.mapping.status);
    const pattern = new RegExp(`^## (${config.tasks.mapping.id_pattern}) `, "gm");
    const backlog = read("repo-a/BACKLOG.md");
    expect([...backlog.matchAll(pattern)].map((m) => m[1])).toEqual([
      "TASK-1",
      "TASK-2",
      "TASK-3",
      "TASK-4",
      "TASK-5",
    ]);
    const statuses = [...backlog.matchAll(/^Status: (.+)$/gm)].map((m) => mapStatus(m[1] as string, mapping));
    expect(statuses.map((s) => s.status)).toEqual(["done", "in_progress", "todo", "blocked", "todo"]);
    expect(statuses.filter((s) => s.warning).map((s) => s.original_status)).toEqual(["on hold"]);
  });
});

describe("repo-b (source §4.1 B, conventions only)", () => {
  it("has the §4.1 B files and no configuration", () => {
    for (const f of ["AGENTS.md", "TASKS.md", "documentation/system-design.md", "app/main.ts"]) {
      expect(existsSync(path(`repo-b/${f}`)), f).toBe(true);
    }
    expect(existsSync(path("repo-b/.project-sync.yaml"))).toBe(false);
  });

  it("uses status words none of which is canonical", () => {
    const words = [...read("repo-b/TASKS.md").matchAll(/ — (.+)$/gm)].map((m) => m[1] as string);
    expect(words).toHaveLength(5);
    const empty = compileStatusMapping(undefined);
    expect(words.every((w) => mapStatus(w, empty).warning !== undefined)).toBe(true);
  });
});
