// Linear and Jira issues for the sync (T-124, FR-13.1; OQ-188): the project's credentials are read in the sync's
// tenant transaction and decrypted with the worker's keyring; the tracker is then read with them. The sync job adds
// this to the repository's reader as `listTrackerIssues`, so a repository whose `.project-sync.yaml` names
// `tasks.source: linear` or `jira` gets its tasks from there. A token is only sent to Linear's API or to the Jira
// site a project manager set, never to a host a repository file names.
import { type Keyring, readTaskTracker, type TaskTrackerProvider, type TenantTransaction } from "@pip/db";
import { jiraIssue, listJiraIssues } from "../adapters/jira/index.js";
import { linearIssue, listLinearIssues } from "../adapters/linear/index.js";
import type { TrackerIssue } from "../adapters/tracker-tasks/index.js";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface TaskTrackerOptions {
  keyring: Keyring;
  /** For tests: the Linear and Jira API double. */
  fetch?: FetchLike;
  linearApiUrl?: string;
}

/** Reads the issues of `key` (a Linear team, a Jira project) of the project's tracker; null without credentials. */
export type TrackerIssueReader = (
  tx: TenantTransaction,
  projectId: string,
  provider: TaskTrackerProvider,
  key: string,
) => Promise<TrackerIssue[] | null>;

export function taskTrackerReader(options: TaskTrackerOptions): TrackerIssueReader {
  return async (tx, projectId, provider, key) => {
    const tracker = await readTaskTracker(tx, options.keyring, projectId, provider);
    if (!tracker) return null;
    const fetchOption = options.fetch ? { fetch: options.fetch } : {};
    if (provider === "linear") {
      const issues = await listLinearIssues(
        {
          token: tracker.token.reveal(),
          ...fetchOption,
          ...(options.linearApiUrl ? { apiUrl: options.linearApiUrl } : {}),
        },
        key,
      );
      return issues.map(linearIssue);
    }
    const site = tracker.site as string;
    const issues = await listJiraIssues(
      { site, email: tracker.email as string, token: tracker.token.reveal(), ...fetchOption },
      key,
    );
    return issues.map((issue) => jiraIssue(issue, site));
  };
}
