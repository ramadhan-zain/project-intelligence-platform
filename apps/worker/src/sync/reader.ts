// How a pull sync reads a repository (OQ-034, OQ-126): one port per provider. The GitHub reader over the App
// installation token comes with T-040; `folder-reader.ts` reads a local folder for tests and development.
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
}

/** The repository a reader is opened for. */
export interface ReaderTarget {
  provider: string;
  /** GitHub `owner/name`. */
  externalId: string;
  url: string;
  integrationId: string;
}

/** Opens a reader on a repository; the worker's is chosen by provider at startup. */
export type ReaderFactory = (target: ReaderTarget) => RepositoryReader | Promise<RepositoryReader>;
