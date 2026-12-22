// Built-in Markdown task adapter, `getTasks()` (T-046; FR-3.13, FR-3.10, AC-2, AC-3; adapter-contract.md).
// Reads one task file with the `tasks.mapping` of `.project-sync.yaml` and yields canonical tasks with a line
// or heading anchor as source reference. Reading the file at a commit is the caller's (OQ-034); this module
// takes its text. Entry shapes, anchors and diagnostics: OQ-120. Status matching and fallback: OQ-102.
import { CanonicalTask } from "@pip/contracts";
import { type CompiledStatusMapping, compileStatusMapping, mapStatus, StatusMappingError } from "@pip/domain";

/** `source.type` of every task this adapter yields. */
export const MARKDOWN_TASK_SOURCE_TYPE = "markdown";

/** `tasks.mapping` of `.project-sync.yaml`; `id_pattern` is required for a Markdown source. */
export interface MarkdownTaskMapping {
  id_pattern: string;
  /** `heading` (default): one task per heading. `line`: one task per list item. */
  title?: "heading" | "line";
  /** `body` (default): the text under the entry. `none`: no description. */
  description?: "body" | "none";
  status?: Readonly<Record<string, string>>;
}

export interface MarkdownTaskSource {
  /** Repository-relative path of the file, e.g. `BACKLOG.md`. */
  path: string;
  content: string;
  mapping: MarkdownTaskMapping;
  /** `updated_at` of every task: the time of the commit the file was read at. */
  updatedAt: string;
}

export type MarkdownTaskDiagnosticCode =
  | "invalid_mapping"
  | "no_tasks"
  | "missing_id"
  | "missing_title"
  | "duplicate_id"
  | "invalid_task"
  | "missing_status"
  | "unmapped_status";

/** One problem found while reading the file; `error` means the entry (or the file) yielded no task. */
export interface MarkdownTaskDiagnostic {
  code: MarkdownTaskDiagnosticCode;
  severity: "error" | "warning";
  path: string;
  /** 1-based line of the entry; absent for a problem of the whole file. */
  line?: number;
  external_id?: string;
  message: string;
}

export interface MarkdownTaskResult {
  tasks: CanonicalTask[];
  diagnostics: MarkdownTaskDiagnostic[];
}

interface Line {
  /** 1-based. */
  number: number;
  text: string;
  /** Inside a fenced code block (or its fence): never an entry. */
  code: boolean;
}

interface Entry {
  line: number;
  /** Text of the heading or list item, markers removed. */
  text: string;
  /** Lines under the entry, for the description and the `Status:` line. */
  body: string[];
  /** `[x]` / `[ ]` of a checklist item. */
  checked?: boolean;
  anchor: string;
}

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const LIST_ITEM = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[([ xX])\][ \t]+)?(.*)$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const STATUS_LINE = /^\s*(?:[-*+]\s+)?status\s*:\s*(.*?)\s*$/i;
/** Between a list item's title and its status: an em dash, an en dash or a spaced hyphen. */
const STATUS_SEPARATOR = /\s+(?:—|–|-)\s+/g;
const ID_PREFIX = /^[[(]\s*/;
const TITLE_PREFIX = /^\s*[\])]?\s*(?:[:.—–|-]\s*)?/;

/** Parses a Markdown task file with its mapping (FR-3.13). Nothing is dropped without a diagnostic. */
export function parseMarkdownTasks(source: MarkdownTaskSource): MarkdownTaskResult {
  const diagnostics: MarkdownTaskDiagnostic[] = [];
  const fileProblem = (code: MarkdownTaskDiagnosticCode, message: string): MarkdownTaskResult => ({
    tasks: [],
    diagnostics: [{ code, severity: "error", path: source.path, message }],
  });

  let idPattern: RegExp;
  let statuses: CompiledStatusMapping;
  try {
    // Anchored at the entry start; the id must not run on into a longer word (`TASK-1` in `TASK-1x`).
    idPattern = new RegExp(`^(?:${source.mapping.id_pattern})(?![A-Za-z0-9_])`);
  } catch {
    return fileProblem("invalid_mapping", `tasks.mapping.id_pattern is not a valid regular expression`);
  }
  try {
    statuses = compileStatusMapping(source.mapping.status);
  } catch (error) {
    if (!(error instanceof StatusMappingError)) throw error;
    return fileProblem("invalid_mapping", `tasks.mapping.status: ${error.message}`);
  }

  const lines = splitLines(source.content);
  const titleMode = source.mapping.title ?? "heading";
  const withDescription = (source.mapping.description ?? "body") === "body";
  const entries = titleMode === "heading" ? headingEntries(lines, idPattern) : listEntries(lines, idPattern);
  const report = (entry: Entry, code: MarkdownTaskDiagnosticCode, message: string, externalId?: string) =>
    diagnostics.push({
      code,
      severity: code === "missing_status" || code === "unmapped_status" ? "warning" : "error",
      path: source.path,
      line: entry.line,
      ...(externalId === undefined ? {} : { external_id: externalId }),
      message,
    });

  const tasks: CanonicalTask[] = [];
  const seen = new Map<string, number>();
  for (const entry of entries) {
    const text = entry.text.replace(ID_PREFIX, "");
    const id = idPattern.exec(text)?.[0];
    if (id === undefined) {
      report(
        entry,
        "missing_id",
        `"${entry.text}" does not start with an id matching tasks.mapping.id_pattern`,
      );
      continue;
    }
    const first = seen.get(id);
    if (first !== undefined) {
      report(entry, "duplicate_id", `${id} is already the task on line ${first}; this entry is skipped`, id);
      continue;
    }
    seen.set(id, entry.line);

    let rest = text.slice(id.length).replace(TITLE_PREFIX, "");
    let body = entry.body;
    let original: string | undefined;
    if (titleMode === "line") {
      const split = splitStatus(rest);
      rest = split.title;
      original = split.status;
    } else {
      const index = body.findIndex((line) => STATUS_LINE.test(stripEmphasis(line)));
      if (index !== -1) {
        original = STATUS_LINE.exec(stripEmphasis(body[index] ?? ""))?.[1] || undefined;
        body = [...body.slice(0, index), ...body.slice(index + 1)];
      }
    }
    const title = rest.trim();
    if (title === "") {
      report(entry, "missing_title", `${id} has no title`, id);
      continue;
    }

    let status: CanonicalTask["status"];
    if (original !== undefined) {
      const mapped = mapStatus(original, statuses);
      status = mapped.status;
      if (mapped.warning) report(entry, "unmapped_status", `${id}: ${mapped.warning.message}`, id);
    } else if (entry.checked !== undefined) {
      // A checklist item without status words: the box is the status.
      status = entry.checked ? "done" : "todo";
      original = entry.checked ? "[x]" : "[ ]";
    } else {
      status = "todo";
      report(entry, "missing_status", `${id} has no status; shown as todo`, id);
    }

    const description = withDescription ? joinBody(body) : null;
    const candidate = {
      external_id: id,
      title,
      description,
      status,
      ...(original === undefined ? {} : { original_status: original }),
      source: {
        type: MARKDOWN_TASK_SOURCE_TYPE,
        path: source.path,
        reference: `${source.path}#${entry.anchor}`,
        line: entry.line,
      },
      updated_at: source.updatedAt,
    };
    const parsed = CanonicalTask.safeParse(candidate);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      report(
        entry,
        "invalid_task",
        `${id}: ${issue?.path.join(".") || "task"} ${issue?.message ?? "is invalid"}`,
        id,
      );
      continue;
    }
    tasks.push(parsed.data);
  }

  if (entries.length === 0) {
    diagnostics.push({
      code: "no_tasks",
      severity: "warning",
      path: source.path,
      message: `No ${titleMode === "heading" ? "heading" : "list item"} starts with an id matching tasks.mapping.id_pattern`,
    });
  }
  return { tasks, diagnostics };
}

function splitLines(content: string): Line[] {
  const lines: Line[] = [];
  let fence: string | undefined;
  content.split(/\r\n|\r|\n/).forEach((text, index) => {
    const marker = FENCE.exec(text)?.[1];
    let code = fence !== undefined;
    if (marker !== undefined) {
      if (fence === undefined) {
        fence = marker;
        code = true;
      } else if (marker[0] === fence[0] && marker.length >= fence.length) {
        fence = undefined;
        code = true;
      }
    }
    lines.push({ number: index + 1, text, code });
  });
  return lines;
}

/**
 * Heading mode: the level of the first heading that starts with an id is the task level; every heading of that
 * level is an entry (one without an id is reported), and its body runs to the next heading at that level or
 * above. Anchors are the heading slugs a Git host renders.
 */
function headingEntries(lines: Line[], idPattern: RegExp): Entry[] {
  const headings: { index: number; level: number; text: string; anchor: string }[] = [];
  const slugs = new Map<string, number>();
  lines.forEach((line, index) => {
    if (line.code) return;
    const match = HEADING.exec(line.text);
    if (!match) return;
    const text = (match[2] ?? "").trim();
    headings.push({ index, level: (match[1] ?? "").length, text, anchor: uniqueSlug(text, slugs) });
  });
  const level = headings.find((h) => idPattern.test(h.text.replace(ID_PREFIX, "")))?.level;
  if (level === undefined) return [];

  const entries: Entry[] = [];
  headings.forEach((heading, position) => {
    if (heading.level !== level) return;
    const end = headings.slice(position + 1).find((h) => h.level <= level)?.index ?? lines.length;
    entries.push({
      line: heading.index + 1,
      text: heading.text,
      body: lines.slice(heading.index + 1, end).map((l) => l.text),
      anchor: heading.anchor,
    });
  });
  return entries;
}

/**
 * Line mode: the indentation of the first list item that starts with an id is the task level; every list item at
 * that indentation is an entry (one without an id is reported), and lines indented under it are its body.
 * Anchors are `L<line>`.
 */
function listEntries(lines: Line[], idPattern: RegExp): Entry[] {
  const items: { index: number; indent: number; text: string; checked?: boolean }[] = [];
  lines.forEach((line, index) => {
    if (line.code) return;
    const match = LIST_ITEM.exec(line.text);
    if (!match) return;
    const box = match[2];
    items.push({
      index,
      indent: indentWidth(match[1] ?? ""),
      text: (match[3] ?? "").trim(),
      ...(box === undefined ? {} : { checked: box !== " " }),
    });
  });
  const indent = items.find((item) => idPattern.test(item.text.replace(ID_PREFIX, "")))?.indent;
  if (indent === undefined) return [];

  return items
    .filter((item) => item.indent === indent)
    .map((item) => {
      const body: string[] = [];
      for (const line of lines.slice(item.index + 1)) {
        if (
          line.text.trim() !== "" &&
          !line.code &&
          indentWidth(/^[ \t]*/.exec(line.text)?.[0] ?? "") <= indent
        ) {
          break;
        }
        body.push(line.text);
      }
      return {
        line: item.index + 1,
        text: item.text,
        body: dedent(body),
        ...(item.checked === undefined ? {} : { checked: item.checked }),
        anchor: `L${item.index + 1}`,
      };
    });
}

/** `Title — status words`: the text after the last separator is the status. */
function splitStatus(text: string): { title: string; status?: string } {
  let last: RegExpExecArray | undefined;
  for (const match of text.matchAll(STATUS_SEPARATOR)) last = match;
  if (last === undefined) return { title: text };
  const status = text.slice(last.index + last[0].length).trim();
  const title = text.slice(0, last.index);
  return status === "" ? { title } : { title, status };
}

/** `**Status:** done` and `` Status: `done` `` read like `Status: done`. */
function stripEmphasis(line: string): string {
  return line.replace(/\*\*|`/g, "");
}

function joinBody(body: string[]): string | null {
  const text = body.join("\n").trim();
  return text === "" ? null : text;
}

function indentWidth(whitespace: string): number {
  return whitespace.replace(/\t/g, "    ").length;
}

function dedent(body: string[]): string[] {
  const widths = body
    .filter((line) => line.trim() !== "")
    .map((line) => indentWidth(/^[ \t]*/.exec(line)?.[0] ?? ""));
  const width = widths.length === 0 ? 0 : Math.min(...widths);
  return body.map((line) =>
    line.replace(/\t/g, "    ").slice(Math.min(width, indentWidth(/^[ \t]*/.exec(line)?.[0] ?? ""))),
  );
}

/** The anchor a Git host gives a heading: lower case, punctuation dropped, spaces as `-`, repeats numbered. */
function uniqueSlug(text: string, slugs: Map<string, number>): string {
  const base = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
  const count = slugs.get(base) ?? 0;
  slugs.set(base, count + 1);
  return count === 0 ? base : `${base}-${count}`;
}
