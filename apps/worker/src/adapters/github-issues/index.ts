// Built-in GitHub Issues task adapter, `getTasks()` + `normalize()` (T-096; FR-13.1, FR-3.10; adapter-contract.md,
// OQ-174): the issues of a repository whose `.project-sync.yaml` says `tasks.source: github_issues` become
// canonical tasks. Reading the issues is the provider reader's (`listIssues`); this module only maps them.
//
// Status: an open issue takes the status of its first label the `tasks.mapping.status` maps (or that names a
// canonical status), else the mapping of `open`, else `todo`; a closed one the mapping of `closed` (or
// `not_planned` when GitHub says so), else `done` (`cancelled` when not planned). The value that decided is kept
// as `original_status` (FR-3.10). A `bug` label makes a bug (OQ-013); a `priority: <level>` label the priority.
import type { CanonicalTask, CanonicalTaskStatus as TaskStatus } from "@pip/contracts";
import { type CompiledStatusMapping, compileStatusMapping, mapStatus, StatusMappingError } from "@pip/domain";

/** `source.type` of every task this adapter yields. */
export const GITHUB_ISSUES_SOURCE_TYPE = "github_issues";
/** How Git activity names an issue (`Fixes #12`), the task id pattern of a GitHub Issues source (T-043). */
export const GITHUB_ISSUE_ID_PATTERN = "#\\d+";

/** An issue as the provider reader returns it (pull requests left out). */
export interface SourceIssue {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  /** GitHub's `state_reason`: `completed`, `not_planned`, `reopened`, or null. */
  state_reason: string | null;
  labels: string[];
  /** Login of the first assignee. */
  assignee: string | null;
  url: string;
  /** ISO 8601. */
  updated_at: string;
}

export interface GithubIssuesInput {
  issues: SourceIssue[];
  /** `tasks.mapping.status` of `.project-sync.yaml`. */
  status?: Readonly<Record<string, string>>;
}

export interface GithubIssuesDiagnostic {
  code: "invalid_mapping" | "invalid_task";
  severity: "error" | "warning";
  path: string;
  external_id?: string;
  message: string;
}

export interface GithubIssuesResult {
  tasks: CanonicalTask[];
  diagnostics: GithubIssuesDiagnostic[];
}

const PRIORITY = /^priority\s*[:/ -]\s*(low|medium|high|urgent)$/i;
const MAX_LABELS = 30;

/** The issue's external id, as Git activity names it. */
export const issueExternalId = (number: number) => `#${number}`;

function statusOf(
  issue: SourceIssue,
  mapping: CompiledStatusMapping,
): { status: TaskStatus; original: string } {
  const lookup = (value: string) => {
    const mapped = mapStatus(value, mapping);
    return mapped.warning ? null : mapped.status;
  };
  if (issue.state === "closed") {
    const notPlanned = issue.state_reason === "not_planned";
    const key = notPlanned ? "not_planned" : "closed";
    return { status: lookup(key) ?? (notPlanned ? "cancelled" : "done"), original: key };
  }
  for (const label of issue.labels) {
    const status = lookup(label);
    if (status) return { status, original: label };
  }
  return { status: lookup("open") ?? "todo", original: "open" };
}

export function issuesToTasks(input: GithubIssuesInput): GithubIssuesResult {
  const diagnostics: GithubIssuesDiagnostic[] = [];
  let mapping: CompiledStatusMapping;
  try {
    mapping = compileStatusMapping(input.status);
  } catch (error) {
    if (!(error instanceof StatusMappingError)) throw error;
    diagnostics.push({
      code: "invalid_mapping",
      severity: "error",
      path: "tasks.mapping.status",
      message: error.message,
    });
    return { tasks: [], diagnostics };
  }
  const tasks: CanonicalTask[] = [];
  for (const issue of input.issues) {
    const externalId = issueExternalId(issue.number);
    const title = issue.title.trim().slice(0, 500);
    if (!title) {
      diagnostics.push({
        code: "invalid_task",
        severity: "error",
        path: issue.url,
        external_id: externalId,
        message: "the issue has no title",
      });
      continue;
    }
    const { status, original } = statusOf(issue, mapping);
    const labels = [...new Set(issue.labels.map((l) => l.trim().slice(0, 50)).filter(Boolean))].slice(
      0,
      MAX_LABELS,
    );
    const priority = issue.labels.map((l) => PRIORITY.exec(l.trim())?.[1]?.toLowerCase()).find(Boolean);
    tasks.push({
      external_id: externalId,
      title,
      description: issue.body ? issue.body.slice(0, 50_000) : null,
      status,
      original_status: original.slice(0, 200),
      priority: (priority as CanonicalTask["priority"]) ?? null,
      type: labels.some((l) => l.toLowerCase() === "bug") ? "bug" : "task",
      assignee: { external_id: issue.assignee },
      labels,
      source: { type: GITHUB_ISSUES_SOURCE_TYPE, reference: externalId, url: issue.url },
      updated_at: issue.updated_at,
    });
  }
  return { tasks, diagnostics };
}
