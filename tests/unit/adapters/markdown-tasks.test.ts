// Built-in Markdown task adapter (T-046; FR-3.13, FR-3.10, AC-2, AC-3; OQ-102, OQ-120).
import { readFileSync } from "node:fs";
import { CanonicalTask, parseProjectSyncConfig } from "@pip/contracts";
import {
  type MarkdownTaskMapping,
  type MarkdownTaskSource,
  parseMarkdownTasks,
} from "@pip/worker/adapters/markdown-tasks";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = new URL("../../fixtures/repos/", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
const updatedAt = "2026-12-22T10:00:00Z";

function run(content: string, mapping: MarkdownTaskMapping, path = "TASKS.md") {
  return parseMarkdownTasks({ path, content, mapping, updatedAt } satisfies MarkdownTaskSource);
}

describe("repo-a BACKLOG.md through its .project-sync.yaml (AC-2, AC-3)", () => {
  const config = parseProjectSyncConfig(parse(read("repo-a/.project-sync.yaml")));
  if (!config.success) throw new Error("fixture config is invalid");
  const tasks = config.data.tasks;
  const mapping = { ...tasks?.mapping, id_pattern: tasks?.mapping?.id_pattern ?? "" };
  const result = run(read(`repo-a/${tasks?.path}`), mapping, tasks?.path);

  it("yields every task as a valid canonical task with the mapped status and original value", () => {
    expect(result.tasks.map((t) => [t.external_id, t.title, t.status, t.original_status])).toEqual([
      ["TASK-1", "Sign-in with e-mail and password", "done", "completed"],
      ["TASK-2", "Password reset", "in_progress", "in_progress"],
      ["TASK-3", "Audit log export", "todo", "pending"],
      ["TASK-4", "Single sign-on", "blocked", "blocked"],
      ["TASK-5", "Dark mode", "todo", "on hold"],
    ]);
    for (const task of result.tasks) expect(CanonicalTask.safeParse(task).success).toBe(true);
  });

  it("takes the body without the Status line as description", () => {
    expect(result.tasks[0]?.description).toBe("Users sign in with their e-mail address and a password.");
    expect(result.tasks[3]?.description).toBe("Waiting for the identity provider's test tenant.");
  });

  it("stores the heading anchor and line as source reference", () => {
    expect(result.tasks[0]?.source).toEqual({
      type: "markdown",
      path: "BACKLOG.md",
      reference: "BACKLOG.md#task-1-sign-in-with-e-mail-and-password",
      line: 3,
    });
    expect(result.tasks[1]?.source.reference).toBe("BACKLOG.md#task-2-password-reset");
    expect(result.tasks.every((t) => t.updated_at === updatedAt)).toBe(true);
  });

  it("reports the unmapped TASK-5 status as a warning", () => {
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "unmapped_status",
        severity: "warning",
        path: "BACKLOG.md",
        line: 27,
        external_id: "TASK-5",
      }),
    ]);
  });
});

describe("repo-b TASKS.md through its own mapping (AC-2, AC-3)", () => {
  const mapping: MarkdownTaskMapping = {
    id_pattern: "WEB-\\d+",
    title: "line",
    description: "none",
    status: {
      Shipped: "done",
      Doing: "in_progress",
      "Waiting for review": "in_review",
      "Not started": "todo",
      Dropped: "cancelled",
    },
  };
  const result = run(read("repo-b/TASKS.md"), mapping);

  it("yields one task per checklist item with the status words mapped", () => {
    expect(result.tasks.map((t) => [t.external_id, t.title, t.status, t.original_status])).toEqual([
      ["WEB-10", "Landing page", "done", "Shipped"],
      ["WEB-11", "Pricing table", "in_progress", "Doing"],
      ["WEB-12", "Contact form", "in_review", "Waiting for review"],
      ["WEB-13", "Newsletter sign-up", "todo", "Not started"],
      ["WEB-14", "Cookie banner", "cancelled", "Dropped"],
    ]);
    expect(result.tasks.every((t) => t.description === null)).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it("stores the line anchor as source reference", () => {
    expect(result.tasks[0]?.source).toEqual({
      type: "markdown",
      path: "TASKS.md",
      reference: "TASKS.md#L3",
      line: 3,
    });
    expect(result.tasks[4]?.source.reference).toBe("TASKS.md#L7");
  });

  it("without a status mapping, falls back to todo with a warning per task", () => {
    const unmapped = run(read("repo-b/TASKS.md"), { id_pattern: "WEB-\\d+", title: "line" });
    expect(unmapped.tasks.map((t) => t.status)).toEqual(["todo", "todo", "todo", "todo", "todo"]);
    expect(unmapped.diagnostics.map((d) => [d.code, d.external_id])).toEqual([
      ["unmapped_status", "WEB-10"],
      ["unmapped_status", "WEB-11"],
      ["unmapped_status", "WEB-12"],
      ["unmapped_status", "WEB-13"],
      ["unmapped_status", "WEB-14"],
    ]);
  });
});

describe("unparseable entries are reported, not dropped silently", () => {
  const heading: MarkdownTaskMapping = { id_pattern: "T-\\d+", status: { open: "todo" } };

  it("reports a heading at the task level without an id", () => {
    const result = run("# Tasks\n\n## T-1 First\n\nStatus: open\n\n## Notes\n\nprose\n", heading);
    expect(result.tasks.map((t) => t.external_id)).toEqual(["T-1"]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "missing_id", severity: "error", line: 7 }),
    ]);
  });

  it("reports an id without a title", () => {
    const result = run("## T-1\n\nStatus: open\n\n## T-2 Second\nStatus: open\n", heading);
    expect(result.tasks.map((t) => t.external_id)).toEqual(["T-2"]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "missing_title", line: 1, external_id: "T-1" }),
    ]);
  });

  it("keeps the first of two entries with the same id and reports the second", () => {
    const result = run("## T-1 First\nStatus: open\n## T-1 Again\nStatus: open\n", heading);
    expect(result.tasks.map((t) => t.title)).toEqual(["First"]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "duplicate_id", line: 3, external_id: "T-1" }),
    ]);
  });

  it("reports a task the canonical schema refuses", () => {
    const result = run(`## T-1 ${"x".repeat(501)}\nStatus: open\n`, heading);
    expect(result.tasks).toEqual([]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "invalid_task", external_id: "T-1" }),
    ]);
  });

  it("shows a task without a status as todo with a warning", () => {
    const result = run("## T-1 First\n\nNo status here.\n", heading);
    expect(result.tasks[0]).toMatchObject({ status: "todo", description: "No status here." });
    expect(result.tasks[0]?.original_status).toBeUndefined();
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "missing_status", severity: "warning", external_id: "T-1" }),
    ]);
  });

  it("reports a file with no task entry", () => {
    const result = run("# Tasks\n\nNothing yet.\n", heading);
    expect(result).toEqual({
      tasks: [],
      diagnostics: [expect.objectContaining({ code: "no_tasks", severity: "warning", path: "TASKS.md" })],
    });
  });

  it("refuses an invalid mapping for the whole file", () => {
    expect(run("## T-1 A\n", { id_pattern: "(" }).diagnostics).toEqual([
      expect.objectContaining({ code: "invalid_mapping", severity: "error" }),
    ]);
    expect(run("## T-1 A\n", { id_pattern: "T-\\d+", status: { open: "later" } }).diagnostics).toEqual([
      expect.objectContaining({ code: "invalid_mapping", message: expect.stringContaining("open") }),
    ]);
  });
});

describe("entry shapes (OQ-120)", () => {
  it("reads bracketed ids, separators, emphasis on the Status line and nested headings", () => {
    const content = [
      "# Board",
      "## [T-1]: First",
      "**Status:** open",
      "Body line.",
      "### Detail",
      "More.",
      "## T-2 - Second",
      "- Status: `done`",
    ].join("\n");
    const result = run(content, { id_pattern: "T-\\d+", status: { open: "todo" } });
    expect(result.tasks.map((t) => [t.external_id, t.title, t.status, t.description])).toEqual([
      ["T-1", "First", "todo", "Body line.\n### Detail\nMore."],
      ["T-2", "Second", "done", null],
    ]);
    expect(result.tasks[0]?.source.reference).toBe("TASKS.md#t-1-first");
  });

  it("does not take an id that runs on into a longer word", () => {
    const result = run("## T-12x Not a task\n## T-3 Task\nStatus: todo\n", { id_pattern: "T-\\d+" });
    expect(result.tasks.map((t) => t.external_id)).toEqual(["T-3"]);
    expect(result.diagnostics.map((d) => d.code)).toEqual(["missing_id"]);
  });

  it("numbers repeated heading anchors like a Git host", () => {
    const content = "## T-2 Other\nStatus: todo\n### T-1 First\n## T-1 First\nStatus: todo\n";
    const result = run(content, { id_pattern: "T-\\d+", description: "none" });
    expect(result.tasks.map((t) => t.source.reference)).toEqual([
      "TASKS.md#t-2-other",
      "TASKS.md#t-1-first-1",
    ]);
  });

  it("ignores headings and items inside fenced code", () => {
    const content = "```\n## T-9 In code\n```\n## T-1 Real\nStatus: todo\n~~~\n- T-8 x\n~~~\n";
    expect(run(content, { id_pattern: "T-\\d+" }).tasks.map((t) => t.external_id)).toEqual(["T-1"]);
  });

  it("line mode: checkbox as status when there are no status words, indented lines as description", () => {
    const content = [
      "- [x] T-1 Done thing",
      "- [ ] T-2 Open thing",
      "  Needs a design.",
      "    - sub point",
      "- T-3 Plain item",
      "- Not a task",
      "1. T-4 Numbered – in review",
    ].join("\n");
    const result = run(content, { id_pattern: "T-\\d+", title: "line" });
    expect(result.tasks.map((t) => [t.external_id, t.status, t.original_status, t.description])).toEqual([
      ["T-1", "done", "[x]", null],
      ["T-2", "todo", "[ ]", "Needs a design.\n  - sub point"],
      ["T-3", "todo", undefined, null],
      ["T-4", "in_review", "in review", null],
    ]);
    expect(result.diagnostics.map((d) => [d.code, d.line])).toEqual([
      ["missing_status", 5],
      ["missing_id", 6],
    ]);
  });

  it("line mode keeps a title with an unspaced hyphen whole", () => {
    const result = run("- T-1 Sign-up form\n", { id_pattern: "T-\\d+", title: "line" });
    expect(result.tasks[0]?.title).toBe("Sign-up form");
  });

  it("line mode reports a list with no task item", () => {
    expect(run("- a\n- b\n", { id_pattern: "T-\\d+", title: "line" }).diagnostics[0]?.code).toBe("no_tasks");
  });
});
