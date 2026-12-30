// How a pull sync reads a repository (OQ-034, OQ-126): one port per provider. The GitHub reader over the App
// installation token is `providers/github/reader.ts` (T-040), the GitLab one over an access token
// `providers/gitlab/reader.ts` (T-095); `folder-reader.ts` reads a local folder for tests and development.
import type { TaskTrackerProvider } from "@pip/db";
import type { RepositoryFile } from "../adapters/docs-discovery/index.js";
import type { TrackerIssue } from "../adapters/tracker-tasks/index.js";

export type { RepositoryFile, TrackerIssue };

/** The commit a branch points at. */
export interface HeadCommit {
  sha: string;
  /** ISO 8601. */
  committed_at: string;
}

/** A commit of the default branch (FR-4.8). */
export interface ReaderCommit {
  sha: string;
  message: string;
  author_name: string;
  author_email?: string | null;
  author_login?: string | null;
  /** ISO 8601. */
  committed_at: string;
  changed_files?: string[];
  url?: string | null;
}

/** An open pull request (FR-2.7). */
export interface ReaderPullRequest {
  number: number;
  title: string;
  body?: string;
  head_branch: string;
  base_branch: string;
  head_sha?: string | null;
  author_name?: string | null;
  author_login?: string | null;
  url: string;
  /** ISO 8601. */
  created_at: string;
}

/** An issue of the repository (FR-13.1, T-096); pull requests are not issues here. */
export interface ReaderIssue {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  state_reason: string | null;
  labels: string[];
  assignee: string | null;
  url: string;
  /** ISO 8601. */
  updated_at: string;
}

/** What the provider says about the repository itself. */
export interface RepositoryDescription {
  /** The provider's repository id. */
  id: string;
  /** `owner/name`. */
  full_name: string;
  default_branch: string;
}

/** A file a compare between two commits reports (T-053). */
export interface ChangedFile {
  path: string;
  status: "added" | "modified" | "removed" | "renamed";
  /** The old path of a renamed file. */
  previous_path?: string;
}

export interface RepositoryReader {
  /** The commit `branch` points at; throws when the branch does not exist. */
  headCommit(branch: string): Promise<HeadCommit>;
  /** Every file of the tree at `commitSha`, with its blob id. */
  listFiles(commitSha: string): Promise<RepositoryFile[]>;
  /** A file's text at `commitSha`; throws when it cannot be read. */
  readFile(commitSha: string, path: string): Promise<string>;
  /** Commits of `branch` since `since`, newest first, at most `limit`. */
  listCommits(branch: string, options: { since: Date; limit: number }): Promise<ReaderCommit[]>;
  /** Every open pull request. */
  listOpenPullRequests(): Promise<ReaderPullRequest[]>;
  /** The repository's provider id, name and default branch; a provider reader has it, the folder reader not. */
  describe?(): Promise<RepositoryDescription>;
  /**
   * The files that differ from `base` to `head` (T-053); null when the provider cannot tell (an unknown or
   * unrelated `base`, e.g. after a force push), so the caller reads the whole tree instead.
   */
  compare?(base: string, head: string): Promise<ChangedFile[] | null>;
  /** Every issue, open and closed (T-096); a provider without issues has none. */
  listIssues?(): Promise<ReaderIssue[]>;
  /**
   * The issues of a Linear team or Jira project (T-124, OQ-188), read with the project's credentials; null when the
   * project has none. Not the provider's: the sync job adds it when the worker can decrypt credentials.
   */
  listTrackerIssues?(provider: TaskTrackerProvider, key: string): Promise<TrackerIssue[] | null>;
}

/** The repository a reader is opened for. */
export interface ReaderTarget {
  provider: string;
  /** GitHub `owner/name`, GitLab `group[/subgroup…]/project`. */
  externalId: string;
  url: string;
  integrationId: string;
  /** The integration's non-secret configuration, e.g. the GitHub installation id. */
  configuration?: unknown;
}

/** Opens a reader on a repository; the worker's is chosen by provider at startup. */
export type ReaderFactory = (target: ReaderTarget) => RepositoryReader | Promise<RepositoryReader>;

/**
 * One factory over the providers' own (FR-4.10): a target goes to its provider's; a provider with none configured
 * throws, which refuses the job (OQ-132). Null when no provider is configured.
 */
export function readerByProvider(factories: Record<string, ReaderFactory | null>): ReaderFactory | null {
  const configured = Object.entries(factories).filter((e): e is [string, ReaderFactory] => e[1] !== null);
  if (configured.length === 0) return null;
  const byName = new Map(configured);
  return (target) => {
    const factory = byName.get(target.provider);
    if (!factory) throw new Error(`no repository reader for provider ${target.provider}`);
    return factory(target);
  };
}
