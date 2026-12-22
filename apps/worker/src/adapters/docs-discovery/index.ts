// Built-in documentation discovery, `discover()` + `getDocuments()` (T-047; FR-3.14, FR-3.11, FR-3.12, AC-4;
// adapter-contract.md). Finds documents in a repository tree at one commit, from `documentation.sources` of
// `.project-sync.yaml` or, without them, from the conventions, and yields canonical documents for the files that
// are new or changed since the stored blob sha. Listing the tree and reading files is the caller's (OQ-034);
// storing the documents is the sync job's (T-052). Conventions, precedence and diagnostics: OQ-121.
import {
  CanonicalDocument,
  type DocumentCategory,
  type DocumentFormat,
  normalizeDocumentCategory,
  type ProjectSyncConfig,
} from "@pip/contracts";

/** One file of the repository tree at the commit being read. */
export interface RepositoryFile {
  /** Repository-relative, `/`-separated. */
  path: string;
  /** Git blob id: unchanged content keeps it across commits. */
  blob_sha: string;
}

export interface DocsDiscoveryInput {
  repositoryId: string;
  branch: string;
  commitSha: string;
  /** `updated_at` of every document: the time of the commit. */
  updatedAt: string;
  files: readonly RepositoryFile[];
  /** `documentation` of `.project-sync.yaml`; with `sources`, only they are read (no conventions). */
  documentation?: ProjectSyncConfig["documentation"];
  /** `tasks` of `.project-sync.yaml`; with a `source`, conventional task files are not reported. */
  tasks?: ProjectSyncConfig["tasks"];
  /** Blob sha stored with each document of this repository, by path: a file with the same sha is not read. */
  known?: Readonly<Record<string, string>>;
  /** Reads a file at the commit; called only for new or changed documents. */
  read(path: string): Promise<string>;
}

export type DocsDiscoveryDiagnosticCode = "source_not_found" | "unreadable" | "invalid_document";

export interface DocsDiscoveryDiagnostic {
  code: DocsDiscoveryDiagnosticCode;
  severity: "error" | "warning";
  path: string;
  message: string;
}

/** A file that holds tasks; `configured: false` means reported only, not parsed, until a mapping exists. */
export interface TaskSourceCandidate {
  path: string;
  configured: false;
}

export interface DocsDiscoveryResult {
  /** New or changed documents, `metadata.blob_sha` set. */
  documents: CanonicalDocument[];
  /** Paths whose stored blob sha matches: nothing to store, no new version. */
  unchanged: string[];
  /** Paths in `known` that are no longer discovered. */
  removed: string[];
  /** Conventional task files (`BACKLOG.md`, `TASKS.md`) found when the configuration names no task source. */
  task_sources: TaskSourceCandidate[];
  diagnostics: DocsDiscoveryDiagnostic[];
}

/** How a document was found, kept in `metadata.discovered_by`. */
export type DiscoveredBy = "configuration" | "convention";

interface Match {
  path: string;
  blobSha: string;
  /** A category, or a configured value that is not one (kept as `custom` with `original_type`). */
  type: string;
  by: DiscoveredBy;
}

/** Directories never searched by convention: dependencies, build output, hidden folders. */
const SKIPPED_SEGMENT = /^(?:node_modules|vendor|dist|build|\..+)$/;
const MARKDOWN = /\.(?:md|markdown|mdx)$/i;

/** Conventions of adapter-contract.md, first match wins (FR-3.14). */
const CONVENTIONS: readonly { test: (path: string, name: string) => boolean; type: DocumentCategory }[] = [
  { test: (_, name) => name === "claude.md" || name === "agents.md", type: "agent_instructions" },
  { test: (path) => path.toLowerCase() === "readme.md", type: "overview" },
  {
    test: (path, name) =>
      (name.startsWith("architecture") && /(?:^|\/)docs?\//i.test(path)) || name.includes("system-design"),
    type: "architecture",
  },
  { test: (_, name) => name.includes("requirements"), type: "requirements" },
  { test: (_, name) => name.includes("specification"), type: "specification" },
];
const TASK_FILES = new Set(["backlog.md", "tasks.md"]);

/** Discovers the documents of a tree and reads the new or changed ones (FR-3.14, AC-4). */
export async function discoverDocuments(input: DocsDiscoveryInput): Promise<DocsDiscoveryResult> {
  const diagnostics: DocsDiscoveryDiagnostic[] = [];
  const sources = input.documentation?.sources;
  const matches =
    sources === undefined ? byConvention(input.files) : byConfiguration(input.files, sources, diagnostics);
  const task_sources: TaskSourceCandidate[] =
    input.tasks?.source === undefined
      ? input.files
          .filter((f) => TASK_FILES.has(basename(f.path)) && !skipped(f.path))
          .map((f) => ({ path: f.path, configured: false }))
      : [];

  const known = input.known ?? {};
  const documents: CanonicalDocument[] = [];
  const unchanged: string[] = [];
  for (const match of matches) {
    if (known[match.path] === match.blobSha) {
      unchanged.push(match.path);
      continue;
    }
    let content: string;
    try {
      content = await input.read(match.path);
    } catch (error) {
      diagnostics.push({
        code: "unreadable",
        severity: "error",
        path: match.path,
        message: `Could not read the file: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    const category = normalizeDocumentCategory(match.type);
    const parsed = CanonicalDocument.safeParse({
      external_id: match.path,
      title: titleOf(content, match.path),
      type: category.type,
      format: formatOf(match.path),
      content,
      source: {
        repository_id: input.repositoryId,
        path: match.path,
        branch: input.branch,
        commit_sha: input.commitSha,
      },
      metadata: { ...category.metadata, blob_sha: match.blobSha, discovered_by: match.by },
      updated_at: input.updatedAt,
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      diagnostics.push({
        code: "invalid_document",
        severity: "error",
        path: match.path,
        message: `${issue?.path.join(".") || "document"} ${issue?.message ?? "is invalid"}`,
      });
      continue;
    }
    documents.push(parsed.data);
  }

  const discovered = new Set(matches.map((m) => m.path));
  const removed = Object.keys(known)
    .filter((path) => !discovered.has(path))
    .sort();
  return { documents, unchanged, removed, task_sources, diagnostics };
}

/** Each configured source in order; a file matched twice keeps its first source's type. */
function byConfiguration(
  files: readonly RepositoryFile[],
  sources: NonNullable<NonNullable<ProjectSyncConfig["documentation"]>["sources"]>,
  diagnostics: DocsDiscoveryDiagnostic[],
): Match[] {
  const matches = new Map<string, Match>();
  for (const source of sources) {
    const pattern = globToRegExp(source.path);
    const found = files.filter((f) => pattern.test(f.path));
    if (found.length === 0) {
      diagnostics.push({
        code: "source_not_found",
        severity: "warning",
        path: source.path,
        message: "documentation.sources names a path that matches no file at this commit",
      });
    }
    for (const file of found) {
      if (matches.has(file.path)) continue;
      matches.set(file.path, {
        path: file.path,
        blobSha: file.blob_sha,
        // Without a type, a file is categorized as by convention, else `custom`.
        type: source.type ?? conventionType(file.path) ?? "custom",
        by: "configuration",
      });
    }
  }
  return [...matches.values()];
}

function byConvention(files: readonly RepositoryFile[]): Match[] {
  const matches: Match[] = [];
  for (const file of files) {
    if (skipped(file.path)) continue;
    const type = conventionType(file.path);
    if (type !== undefined) matches.push({ path: file.path, blobSha: file.blob_sha, type, by: "convention" });
  }
  return matches;
}

function conventionType(path: string): DocumentCategory | undefined {
  if (!MARKDOWN.test(path)) return undefined;
  const name = basename(path);
  return CONVENTIONS.find((c) => c.test(path, name))?.type;
}

function skipped(path: string): boolean {
  return path
    .split("/")
    .slice(0, -1)
    .some((segment) => SKIPPED_SEGMENT.test(segment));
}

function basename(path: string): string {
  return (path.split("/").pop() ?? path).toLowerCase();
}

/** The first `# ` heading, else the file name without extension. */
function titleOf(content: string, path: string): string {
  const heading = /^ {0,3}#[ \t]+(.+?)[ \t#]*$/m.exec(content)?.[1]?.trim();
  if (heading) return heading.slice(0, 500);
  const name = path.split("/").pop() ?? path;
  return name.replace(/\.[^.]+$/, "") || name;
}

function formatOf(path: string): DocumentFormat {
  if (MARKDOWN.test(path)) return "markdown";
  if (/\.json$/i.test(path)) return "json";
  return "text";
}

/** `**` any depth (including none), `*` within a segment, `?` one character; everything else literal. */
export function globToRegExp(glob: string): RegExp {
  let out = "";
  const path = glob.replace(/^\.\//, "");
  for (let i = 0; i < path.length; i++) {
    const char = path[i] as string;
    if (char === "*" && path[i + 1] === "*") {
      const slash = path[i + 2] === "/";
      out += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (char === "*") {
      out += "[^/]*";
    } else if (char === "?") {
      out += "[^/]";
    } else {
      out += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${out}$`);
}
