// Built-in Linear task adapter, `getTasks()` + `normalize()` (T-124, FR-13.1, FR-3.10; adapter-contract.md, OQ-188):
// the issues of one Linear team, read over the GraphQL API with the project's API key, become the repository's
// tasks when its `.project-sync.yaml` says `tasks.source: linear` and `tasks.linear.team: <key>`. No Linear SDK: one
// paginated query over `fetch`. External id the issue identifier (`ENG-12`), task id pattern `ENG-\d+`.
//
// Status: the workflow state's name as `tasks.mapping.status` maps it (or as it names a canonical status), else by
// its type: `triage`, `backlog` → backlog; `unstarted` → todo; `started` → in_progress; `completed` → done;
// `canceled` → cancelled. Priority 1–4 is urgent, high, medium, low; 0 none. Assignee: the user's email.
import type { CanonicalTaskStatus } from "@pip/contracts";
import { type TrackerIssue, trackerIssuesToTasks } from "../tracker-tasks/index.js";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** `source.type` of every task this adapter yields. */
export const LINEAR_SOURCE_TYPE = "linear";
export const LINEAR_API_URL = "https://api.linear.app/graphql";
/** Most pages of 100 issues read in one pass. */
const MAX_PAGES = 100;

export class LinearApiError extends Error {
  constructor(message: string) {
    super(`Linear: ${message}`);
    this.name = "LinearApiError";
  }
}

/** An issue as the query below returns it. */
export interface LinearIssue {
  identifier: string;
  title: string;
  description?: string | null;
  url: string;
  updatedAt: string;
  priority?: number | null;
  state?: { name: string; type: string } | null;
  assignee?: { email?: string | null } | null;
  labels?: { nodes: { name: string }[] } | null;
  parent?: { identifier: string } | null;
}

const ISSUES_QUERY = `query TeamIssues($team: String!, $after: String) {
  issues(first: 100, after: $after, filter: { team: { key: { eq: $team } } }) {
    nodes {
      identifier title description url updatedAt priority
      state { name type }
      assignee { email }
      labels { nodes { name } }
      parent { identifier }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

export interface LinearClientOptions {
  /** A personal API key (`lin_api_…`); sent as the `Authorization` header as Linear asks. */
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** Every issue of the team, archived ones left out (Linear's default). */
export async function listLinearIssues(options: LinearClientOptions, team: string): Promise<LinearIssue[]> {
  const fetchImpl = options.fetch ?? fetch;
  const out: LinearIssue[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetchImpl(options.apiUrl ?? LINEAR_API_URL, {
      method: "POST",
      headers: { authorization: options.token, "content-type": "application/json" },
      body: JSON.stringify({ query: ISSUES_QUERY, variables: { team, after } }),
    });
    if (!res.ok) throw new LinearApiError(`HTTP ${res.status}`);
    const body = (await res.json()) as {
      data?: {
        issues?: { nodes: LinearIssue[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
      };
      errors?: { message: string }[];
    };
    if (body.errors?.length) throw new LinearApiError(body.errors.map((e) => e.message).join("; "));
    const issues = body.data?.issues;
    if (!issues) throw new LinearApiError("no issues in the answer");
    out.push(...issues.nodes);
    if (!issues.pageInfo.hasNextPage || !issues.pageInfo.endCursor) break;
    after = issues.pageInfo.endCursor;
  }
  return out;
}

const BY_TYPE: Record<string, CanonicalTaskStatus> = {
  triage: "backlog",
  backlog: "backlog",
  unstarted: "todo",
  started: "in_progress",
  completed: "done",
  canceled: "cancelled",
};
const PRIORITY = [null, "urgent", "high", "medium", "low"] as const;

/** An issue in the fields a task takes. */
export function linearIssue(issue: LinearIssue): TrackerIssue {
  const state = issue.state ?? { name: "unstarted", type: "unstarted" };
  return {
    key: issue.identifier,
    title: issue.title ?? "",
    description: issue.description ?? null,
    status: state.name,
    fallback: BY_TYPE[state.type] ?? "todo",
    priority: PRIORITY[issue.priority ?? 0] ?? null,
    bug: false,
    assignee: issue.assignee?.email ?? null,
    labels: (issue.labels?.nodes ?? []).map((l) => l.name),
    parent: issue.parent?.identifier ?? null,
    url: issue.url,
    updated_at: issue.updatedAt,
  };
}

/** The team's issues as canonical tasks, with what could not be read. */
export function linearIssuesToTasks(
  issues: readonly LinearIssue[],
  status?: Readonly<Record<string, string>>,
) {
  return trackerIssuesToTasks(LINEAR_SOURCE_TYPE, issues.map(linearIssue), status);
}
