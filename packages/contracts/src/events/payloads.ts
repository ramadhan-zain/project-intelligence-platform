// Event payloads v1 (docs/fsd/event-envelope-contract.md §Payloads; OQ-104 – OQ-106). Objects are loose:
// unknown keys are kept as received. A change to any of these is a new `schema_version`, never an edit.
import { z } from "zod";
import {
  CanonicalDocument,
  CanonicalTask,
  CanonicalTaskUpdate,
  CommitSha,
  ExternalId,
  SourceReference,
} from "../adapter/canonical.js";
import { CanonicalTaskStatus, REPOSITORY_PROVIDERS } from "../enums.js";

const Timestamp = z.iso.datetime({ offset: true });
const FilePath = z.string().min(1).max(1000);
const BranchName = z.string().min(1).max(255);
const Text = z.string().max(50_000);

export const TaskCreatedPayloadV1 = CanonicalTask;
export const TaskUpdatedPayloadV1 = CanonicalTaskUpdate;
export const TaskDeletedPayloadV1 = z.looseObject({});

export const DocumentationUpdatedPayloadV1 = CanonicalDocument;
export const DocumentationDeletedPayloadV1 = z.looseObject({ path: FilePath });

export const DecisionPublishedPayloadV1 = z.looseObject({
  title: z.string().trim().min(1).max(500),
  context: Text,
  decision: Text,
  consequences: Text,
  source: SourceReference,
});

/** Agent-generated, never authoritative (BR-012). */
export const ProgressPublishedPayloadV1 = z.looseObject({
  task_external_id: ExternalId.optional(),
  summary: z.string().trim().min(1).max(10_000),
  status: CanonicalTaskStatus.optional(),
  details: Text.optional(),
});

export const ImplementationSummaryPayloadV1 = z.looseObject({
  task_external_id: ExternalId,
  summary: z.string().trim().min(1).max(10_000),
  changed_files: z.array(FilePath).max(5000),
  /** Pull request number in the repository. */
  pull_request: z.int().min(1).optional(),
  commits: z.array(CommitSha).max(1000),
});
export type ImplementationSummaryPayloadV1 = z.infer<typeof ImplementationSummaryPayloadV1>;

const GitAuthor = z.looseObject({
  name: z.string().max(200).nullable(),
  email: z.string().max(320).nullable().optional(),
  /** Account name at the provider, when known. */
  login: z.string().max(200).nullable().optional(),
});

export const GitRepositoryConnectedPayloadV1 = z.looseObject({
  provider: z.enum(REPOSITORY_PROVIDERS),
  /** Repository id at the provider. */
  external_id: ExternalId,
  full_name: z.string().min(1).max(300),
  default_branch: BranchName,
});

export const GitBranchCreatedPayloadV1 = z.looseObject({ name: BranchName });
export type GitBranchCreatedPayloadV1 = z.infer<typeof GitBranchCreatedPayloadV1>;

export const GitPushPayloadV1 = z.looseObject({
  /** Full ref, e.g. `refs/heads/main`. */
  ref: z.string().min(1).max(300),
  before: CommitSha,
  after: CommitSha,
  forced: z.boolean().optional(),
  /** Each commit also arrives as its own `git.commit_created`. */
  commits: z.array(CommitSha).max(2048),
});
export type GitPushPayloadV1 = z.infer<typeof GitPushPayloadV1>;

/** FR-4.4: sha, message, author, time, changed files, branch. */
export const GitCommitCreatedPayloadV1 = z.looseObject({
  sha: CommitSha,
  message: Text,
  author: GitAuthor,
  committed_at: Timestamp,
  branch: BranchName.nullable(),
  changed_files: z.array(FilePath).max(5000),
  url: z.url().optional(),
});
export type GitCommitCreatedPayloadV1 = z.infer<typeof GitCommitCreatedPayloadV1>;

/** Pull request state transitions of FR-4.3. */
export const PULL_REQUEST_ACTIONS = [
  "opened",
  "updated",
  "approved",
  "changes_requested",
  "merged",
  "closed",
] as const;
export const PullRequestAction = z.enum(PULL_REQUEST_ACTIONS);
export type PullRequestAction = z.infer<typeof PullRequestAction>;

/** FR-2.7: branch, target branch, title, status, author, merge time, URL. */
export const GitPullRequestPayloadV1 = z.looseObject({
  action: PullRequestAction,
  number: z.int().min(1),
  title: z.string().max(1000),
  body: Text.nullable(),
  head_branch: BranchName,
  base_branch: BranchName,
  head_sha: CommitSha.optional(),
  author: GitAuthor.optional(),
  url: z.url(),
  merged_at: Timestamp.nullable().optional(),
  merge_commit_sha: CommitSha.nullable().optional(),
});
export type GitPullRequestPayloadV1 = z.infer<typeof GitPullRequestPayloadV1>;

/** OQ-018, OQ-039. */
export const GitReleasePayloadV1 = z.looseObject({
  tag: z.string().min(1).max(255),
  name: z.string().max(500).nullable(),
  published_at: Timestamp,
  /** Branch or commit the tag points at. */
  target_commitish: z.string().min(1).max(255),
  url: z.url(),
});
export type GitReleasePayloadV1 = z.infer<typeof GitReleasePayloadV1>;
