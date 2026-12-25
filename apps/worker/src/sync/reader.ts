// How a pull sync reads a repository (OQ-034, OQ-126): one port per provider. The GitHub reader over the App
// installation token is `providers/github/reader.ts` (T-040); `folder-reader.ts` reads a local folder for tests and
// development.
import type { RepositoryFile } from "../adapters/docs-discovery/index.js";

export type { RepositoryFile };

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
}

/** The repository a reader is opened for. */
export interface ReaderTarget {
  provider: string;
  /** GitHub `owner/name`. */
  externalId: string;
  url: string;
  integrationId: string;
  /** The integration's non-secret configuration, e.g. the GitHub installation id. */
  configuration?: unknown;
}

/** Opens a reader on a repository; the worker's is chosen by provider at startup. */
export type ReaderFactory = (target: ReaderTarget) => RepositoryReader | Promise<RepositoryReader>;
