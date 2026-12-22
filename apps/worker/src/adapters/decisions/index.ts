// Built-in decisions discovery, `getDecisions()` (T-048; FR-3.5, FR-2.5; adapter-contract.md). Reads ADR-style
// Markdown files of the `decisions.path` folder (or a conventional ADR folder) into technical decision records
// with source references, in the shape of the `decision.published` payload. A file whose blob sha is unchanged
// is not read; a stored decision whose file is gone is marked superseded, never deleted. Listing the tree and
// reading blobs is the caller's (OQ-034); storing is the sync job's (T-052). Sections, folders, status: OQ-122.
import { DecisionPublishedPayloadV1 } from "@pip/contracts";

/** `source.type` of every decision this adapter yields. */
export const DECISION_SOURCE_TYPE = "markdown";

/** Folders read when `.project-sync.yaml` names no `decisions.path`, first one present wins. */
export const CONVENTIONAL_DECISION_FOLDERS = ["docs/adr", "docs/decisions", "adr", "decisions"] as const;

export interface DecisionFile {
  path: string;
  blob_sha: string;
}

export interface DecisionsInput {
  commitSha: string;
  files: readonly DecisionFile[];
  /** `decisions.path` of `.project-sync.yaml`. */
  path?: string;
  /** Blob sha stored with each decision of this repository, by path. */
  known?: Readonly<Record<string, string>>;
  read(path: string): Promise<string>;
}

/** A decision record: the `decision.published` payload plus what the store keeps beside it. */
export type DiscoveredDecision = ReturnType<typeof DecisionPublishedPayloadV1.parse> & {
  external_id: string;
  /** The ADR's own status line or section (e.g. `Accepted`), as written; absent when it has none. */
  original_status?: string;
  author_name?: string;
  /** `standard`: ADR sections found. `free_form`: the whole body is the decision. */
  layout: "standard" | "free_form";
  blob_sha: string;
  commit_sha: string;
};

/** A stored decision whose file is no longer there: mark it superseded, keep the record. */
export interface SupersededDecision {
  external_id: string;
  path: string;
  reason: "source_removed";
}

export interface DecisionsDiagnostic {
  code: "folder_not_found" | "unreadable" | "invalid_decision";
  severity: "error" | "warning";
  path: string;
  message: string;
}

export interface DecisionsResult {
  decisions: DiscoveredDecision[];
  unchanged: string[];
  superseded: SupersededDecision[];
  diagnostics: DecisionsDiagnostic[];
}

/** Files in an ADR folder that are not decisions. */
const NOT_A_DECISION = /^(?:readme|index|template|adr-template|_template)\.md$/i;
const SECTION = /^ {0,3}#{2,6}[ \t]+(.+?)[ \t#]*$/;
const TITLE = /^ {0,3}#[ \t]+(.+?)[ \t#]*$/;
const PREAMBLE_FIELD = /^\s*(?:[-*]\s+)?(status|authors?|deciders)\s*:\s*(.+?)\s*$/i;
type Section = "context" | "decision" | "consequences" | "status";

/** Section headings of the common ADR templates (Nygard, MADR), by their opening words. */
function sectionOf(heading: string): Section | undefined {
  const text = heading.toLowerCase().replace(/[*_`]/g, "").trim();
  if (text.startsWith("context")) return "context";
  if (text.startsWith("decision")) return "decision";
  if (text.startsWith("consequences")) return "consequences";
  if (text === "status") return "status";
  return undefined;
}

/** Reads the decision files of the folder at a commit (FR-3.5). */
export async function discoverDecisions(input: DecisionsInput): Promise<DecisionsResult> {
  const diagnostics: DecisionsDiagnostic[] = [];
  const folder = folderOf(input, diagnostics);
  const files =
    folder === undefined
      ? []
      : input.files.filter((f) => {
          if (!f.path.startsWith(`${folder}/`)) return false;
          const name = f.path.slice(folder.length + 1);
          return !name.includes("/") && /\.md$/i.test(name) && !NOT_A_DECISION.test(name);
        });

  const known = input.known ?? {};
  const decisions: DiscoveredDecision[] = [];
  const unchanged: string[] = [];
  for (const file of files) {
    if (known[file.path] === file.blob_sha) {
      unchanged.push(file.path);
      continue;
    }
    let content: string;
    try {
      content = await input.read(file.path);
    } catch (error) {
      diagnostics.push({
        code: "unreadable",
        severity: "error",
        path: file.path,
        message: `Could not read the file: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    const parsed = parseDecision(content, file.path);
    const record = DecisionPublishedPayloadV1.safeParse({
      ...parsed,
      source: { type: DECISION_SOURCE_TYPE, path: file.path, reference: file.path },
    });
    if (!record.success || parsed.decision.trim() === "") {
      const issue = record.success ? undefined : record.error.issues[0];
      diagnostics.push({
        code: "invalid_decision",
        severity: "error",
        path: file.path,
        message: issue ? `${issue.path.join(".")} ${issue.message}` : "the file has no decision text",
      });
      continue;
    }
    decisions.push({
      ...record.data,
      external_id: file.path,
      ...(parsed.original_status === undefined ? {} : { original_status: parsed.original_status }),
      ...(parsed.author_name === undefined ? {} : { author_name: parsed.author_name }),
      layout: parsed.layout,
      blob_sha: file.blob_sha,
      commit_sha: input.commitSha,
    });
  }

  const present = new Set(files.map((f) => f.path));
  const superseded = Object.keys(known)
    .filter((path) => !present.has(path))
    .sort()
    .map((path) => ({ external_id: path, path, reason: "source_removed" as const }));
  return { decisions, unchanged, superseded, diagnostics };
}

function folderOf(input: DecisionsInput, diagnostics: DecisionsDiagnostic[]): string | undefined {
  const hasFolder = (folder: string) => input.files.some((f) => f.path.startsWith(`${folder}/`));
  if (input.path !== undefined) {
    const folder = input.path.replace(/^\.\//, "").replace(/\/+$/, "");
    if (!hasFolder(folder)) {
      diagnostics.push({
        code: "folder_not_found",
        severity: "warning",
        path: folder,
        message: "decisions.path names a folder with no file at this commit",
      });
      return undefined;
    }
    return folder;
  }
  return CONVENTIONAL_DECISION_FOLDERS.find(hasFolder);
}

interface ParsedDecision {
  title: string;
  context: string;
  decision: string;
  consequences: string;
  original_status?: string;
  author_name?: string;
  layout: "standard" | "free_form";
}

/**
 * Title from the first `# ` heading (else the file name). With a `Decision…` section the ADR sections are read
 * (Context, Decision, Consequences, Status; other sections stay out); without one the whole body is the decision.
 * `Status:` and `Author:` / `Deciders:` lines before the first section are read too.
 */
export function parseDecision(content: string, path: string): ParsedDecision {
  const lines = content.split(/\r\n|\r|\n/);
  const titleIndex = lines.findIndex((line) => TITLE.test(line));
  const title =
    (titleIndex === -1 ? undefined : TITLE.exec(lines[titleIndex] ?? "")?.[1]?.trim()) ||
    (path.split("/").pop() ?? path).replace(/\.md$/i, "");
  const body = titleIndex === -1 ? lines : lines.slice(titleIndex + 1);

  const sections = new Map<Section, string[]>();
  const preamble: string[] = [];
  let current: Section | null | undefined; // undefined: before any section; null: a section we do not read
  for (const line of body) {
    const heading = SECTION.exec(line)?.[1];
    if (heading !== undefined) {
      current = sectionOf(heading) ?? null;
      if (current !== null && !sections.has(current)) sections.set(current, []);
      continue;
    }
    if (current === undefined) preamble.push(line);
    else if (current !== null) sections.get(current)?.push(line);
  }

  let original_status: string | undefined;
  let author_name: string | undefined;
  const rest: string[] = [];
  for (const line of preamble) {
    const field = PREAMBLE_FIELD.exec(line.replace(/\*\*/g, ""));
    if (field?.[1] && field[2]) {
      if (field[1].toLowerCase() === "status") original_status ??= field[2];
      else author_name ??= field[2];
    } else rest.push(line);
  }
  const statusSection = text(sections.get("status") ?? []);
  if (statusSection !== "") original_status = statusSection.split("\n")[0]?.trim();

  const optional = {
    ...(original_status ? { original_status } : {}),
    ...(author_name ? { author_name } : {}),
  };
  if (!sections.has("decision")) {
    return {
      title,
      context: "",
      decision: text([...rest, ...body.slice(preamble.length)]),
      consequences: "",
      layout: "free_form",
      ...optional,
    };
  }
  return {
    title,
    context: text(sections.get("context") ?? []),
    decision: text(sections.get("decision") ?? []),
    consequences: text(sections.get("consequences") ?? []),
    layout: "standard",
    ...optional,
  };
}

function text(lines: string[]): string {
  return lines.join("\n").trim();
}
