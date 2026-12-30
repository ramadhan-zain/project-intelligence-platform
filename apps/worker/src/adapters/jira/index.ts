// Built-in Jira task adapter, `getTasks()` + `normalize()` (T-124, FR-13.1, FR-3.10; adapter-contract.md, OQ-188):
// the issues of one Jira project, read over the REST API v3 (`/rest/api/3/search/jql`) on the site a project manager
// set, with that account's email and API token, become the repository's tasks when its `.project-sync.yaml` says
// `tasks.source: jira` and `tasks.jira.project: <key>`. No Jira SDK: one paginated search over `fetch`. External id
// the issue key (`PROJ-7`), task id pattern `PROJ-\d+`.
//
// Status: the status name as `tasks.mapping.status` maps it (or as it names a canonical status), else by its
// category: `new` → todo, `indeterminate` → in_progress, `done` → done. Priority Highest → urgent, High → high,
// Medium → medium, Low and Lowest → low. Issue type Bug → bug. Assignee: the account id. The description (Atlassian
// Document Format) is kept as plain text.
import type { CanonicalTask, CanonicalTaskStatus } from "@pip/contracts";
import { type TrackerIssue, trackerIssuesToTasks } from "../tracker-tasks/index.js";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** `source.type` of every task this adapter yields. */
export const JIRA_SOURCE_TYPE = "jira";
const FIELDS = "summary,description,status,priority,labels,assignee,issuetype,parent,updated";
/** Most pages of 100 issues read in one pass. */
const MAX_PAGES = 100;

export class JiraApiError extends Error {
  constructor(message: string) {
    super(`Jira: ${message}`);
    this.name = "JiraApiError";
  }
}

/** An issue as the search returns it, in the fields asked for. */
export interface JiraIssue {
  key: string;
  fields: {
    summary?: string | null;
    description?: unknown;
    status?: { name: string; statusCategory?: { key: string } | null } | null;
    priority?: { name: string } | null;
    labels?: string[] | null;
    assignee?: { accountId?: string | null } | null;
    issuetype?: { name: string } | null;
    parent?: { key: string } | null;
    /** Jira's `2026-12-20T10:00:00.000+0000`. */
    updated: string;
  };
}

export interface JiraClientOptions {
  /** `https://acme.atlassian.net`, as the project manager set it. */
  site: string;
  email: string;
  token: string;
  fetch?: FetchLike;
}

/** A project key in JQL, quoted. */
const jqlString = (value: string) => `"${value.replace(/["\\]/g, "\\$&")}"`;

/** Every issue of the project, by key. */
export async function listJiraIssues(options: JiraClientOptions, project: string): Promise<JiraIssue[]> {
  const fetchImpl = options.fetch ?? fetch;
  const auth = Buffer.from(`${options.email}:${options.token}`).toString("base64");
  const base = options.site.replace(/\/+$/, "");
  const out: JiraIssue[] = [];
  let token: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({
      jql: `project = ${jqlString(project)} ORDER BY key ASC`,
      fields: FIELDS,
      maxResults: "100",
      ...(token ? { nextPageToken: token } : {}),
    });
    const res = await fetchImpl(`${base}/rest/api/3/search/jql?${query}`, {
      headers: { authorization: `Basic ${auth}`, accept: "application/json" },
    });
    if (!res.ok) throw new JiraApiError(`HTTP ${res.status}`);
    const body = (await res.json()) as {
      issues?: JiraIssue[];
      nextPageToken?: string | null;
      isLast?: boolean;
    };
    out.push(...(body.issues ?? []));
    if (body.isLast !== false || !body.nextPageToken) break;
    token = body.nextPageToken;
  }
  return out;
}

const BY_CATEGORY: Record<string, CanonicalTaskStatus> = {
  new: "todo",
  indeterminate: "in_progress",
  done: "done",
};
const PRIORITY: Record<string, NonNullable<CanonicalTask["priority"]>> = {
  highest: "urgent",
  high: "high",
  medium: "medium",
  low: "low",
  lowest: "low",
};

type AdfNode = { type?: string; text?: string; content?: AdfNode[] };
const BLOCKS = new Set(["paragraph", "heading", "blockquote", "codeBlock", "rule", "panel", "mediaSingle"]);

/** Atlassian Document Format to plain text: text runs, a line per block, `- ` per list item. */
export function adfToText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  const lines: string[] = [];
  const walk = (node: AdfNode, prefix: string): string => {
    if (node.type === "text") return node.text ?? "";
    if (node.type === "hardBreak") return "\n";
    const inner = node.content ?? [];
    if (node.type === "bulletList" || node.type === "orderedList") {
      for (const item of inner) lines.push(`${prefix}- ${walk(item, `${prefix}  `).trim()}`);
      return "";
    }
    const text = inner.map((child) => walk(child, prefix)).join("");
    if (node.type && BLOCKS.has(node.type) && prefix === "") {
      if (text.trim()) lines.push(text);
      return "";
    }
    return text;
  };
  const rest = walk(value as AdfNode, "");
  if (rest.trim()) lines.push(rest);
  const text = lines.join("\n\n").trim();
  return text || null;
}

/** Jira's `+0000` offset as ISO 8601's `+00:00`. */
const isoTime = (value: string) => new Date(value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")).toISOString();

/** An issue in the fields a task takes; `site` makes its browse URL. */
export function jiraIssue(issue: JiraIssue, site: string): TrackerIssue {
  const f = issue.fields;
  const status = f.status ?? { name: "To Do", statusCategory: { key: "new" } };
  return {
    key: issue.key,
    title: f.summary ?? "",
    description: adfToText(f.description),
    status: status.name,
    fallback: BY_CATEGORY[status.statusCategory?.key ?? ""] ?? "todo",
    priority: f.priority ? (PRIORITY[f.priority.name.toLowerCase()] ?? null) : null,
    bug: f.issuetype?.name.toLowerCase() === "bug",
    assignee: f.assignee?.accountId ?? null,
    labels: f.labels ?? [],
    parent: f.parent?.key ?? null,
    url: `${site.replace(/\/+$/, "")}/browse/${encodeURIComponent(issue.key)}`,
    updated_at: isoTime(f.updated),
  };
}

/** The project's issues as canonical tasks, with what could not be read. */
export function jiraIssuesToTasks(
  issues: readonly JiraIssue[],
  site: string,
  status?: Readonly<Record<string, string>>,
) {
  return trackerIssuesToTasks(
    JIRA_SOURCE_TYPE,
    issues.map((issue) => jiraIssue(issue, site)),
    status,
  );
}
