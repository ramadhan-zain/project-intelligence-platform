// Git activity (T-025, FR-2.7, FR-2.11, FR-2.12, FR-2.13, FR-4.8): branches, commits, pull requests with their
// status history, releases, and the links from tasks and technical decisions to them. Entities: OQ-010, OQ-039;
// link sources and suppression: OQ-101; task↔branch, decision↔change and history: OQ-109. Each item belongs to
// one repository and none is required (FR-2.13); a link joins rows of the same project. RLS: OQ-004.
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { technicalDecisions } from "./documents.js";
import { oneOf, shareRead, tenantIsolation, timestamps } from "./shared.js";
import { tasks } from "./tasks.js";
import { repositories, users } from "./tenancy.js";

/** How a task link came about, strongest first (OQ-010, OQ-101); same values as `LINK_SOURCES` in @pip/domain. */
export const GIT_LINK_SOURCES = ["manual", "adapter", "branch", "description", "message"] as const;
/** Same values as `PullRequestLink.state` in @pip/domain. */
export const PULL_REQUEST_STATUSES = ["open", "closed", "merged"] as const;
/** `git.pull_request` actions (event-envelope-contract.md). */
export const PULL_REQUEST_ACTIONS = [
  "opened",
  "updated",
  "approved",
  "changes_requested",
  "merged",
  "closed",
] as const;
/** How a decision was tied to the change that implements it (OQ-109). */
export const DECISION_CHANGE_SOURCES = ["manual", "adapter", "agent"] as const;

/** A full SHA-1 or SHA-256 object name, lower case. */
const sha = (column: string) => sql.raw(`${column} ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'`);

interface RepositoryScoped {
  repositoryId: AnyPgColumn;
  projectId: AnyPgColumn;
  organizationId: AnyPgColumn;
}

const repositoryFk = (table: string, t: RepositoryScoped) =>
  foreignKey({
    name: `${table}_repository_fk`,
    columns: [t.repositoryId, t.projectId, t.organizationId],
    foreignColumns: [repositories.id, repositories.projectId, repositories.organizationId],
  });

export const branches = pgTable(
  "branches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    repositoryId: uuid("repository_id").notNull(),
    name: text("name").notNull(),
    /** Last commit of the branch; null when unknown. */
    headSha: text("head_sha"),
    /** Reachable from the repository's default branch (OQ-018). */
    mergedIntoDefault: boolean("merged_into_default").notNull().default(false),
    mergedAt: timestamp("merged_at", { withTimezone: true }),
    /** Removed at the provider; the row stays for history. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    repositoryFk("branches", t),
    unique("branches_id_project_organization_key").on(t.id, t.projectId, t.organizationId),
    unique("branches_repository_name_key").on(t.repositoryId, t.name),
    check("branches_name_check", sql`name <> ''`),
    check("branches_head_sha_check", sha("head_sha")),
    check("branches_merged_at_check", sql`merged_at is null or merged_into_default`),
    tenantIsolation(),
  ],
);

/** One commit (FR-4.8); the author is kept as named at the provider. */
export const commits = pgTable(
  "commits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    repositoryId: uuid("repository_id").notNull(),
    sha: text("sha").notNull(),
    message: text("message").notNull(),
    authorName: text("author_name").notNull(),
    authorEmail: text("author_email"),
    authorLogin: text("author_login"),
    committedAt: timestamp("committed_at", { withTimezone: true }).notNull(),
    /** Branch the commit was first seen on. */
    branch: text("branch"),
    /** Paths changed by the commit (FR-4.4, FR-4.8). */
    changedFiles: text("changed_files").array().notNull().default(sql`'{}'::text[]`),
    url: text("url"),
    ...timestamps,
  },
  (t) => [
    repositoryFk("commits", t),
    unique("commits_id_project_organization_key").on(t.id, t.projectId, t.organizationId),
    unique("commits_repository_sha_key").on(t.repositoryId, t.sha),
    index("commits_project_committed_at_idx").on(t.projectId, t.committedAt),
    check("commits_sha_check", sha("sha")),
    tenantIsolation(),
  ],
);

/** One pull request (FR-2.7); `number` is its external id in the repository. History: `pull_request_status_history`. */
export const pullRequests = pgTable(
  "pull_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    repositoryId: uuid("repository_id").notNull(),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    headBranch: text("head_branch").notNull(),
    baseBranch: text("base_branch").notNull(),
    headSha: text("head_sha"),
    status: text("status").notNull().default("open"),
    authorName: text("author_name"),
    authorLogin: text("author_login"),
    mergedAt: timestamp("merged_at", { withTimezone: true }),
    mergeCommitSha: text("merge_commit_sha"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    url: text("url").notNull(),
    ...timestamps,
  },
  (t) => [
    repositoryFk("pull_requests", t),
    unique("pull_requests_id_project_organization_key").on(t.id, t.projectId, t.organizationId),
    unique("pull_requests_repository_number_key").on(t.repositoryId, t.number),
    index("pull_requests_project_status_idx").on(t.projectId, t.status),
    check("pull_requests_number_check", sql`number >= 1`),
    check("pull_requests_status_check", oneOf("status", PULL_REQUEST_STATUSES)),
    check("pull_requests_merged_check", sql`(status = 'merged') = (merged_at is not null)`),
    check("pull_requests_head_sha_check", sha("head_sha")),
    check("pull_requests_merge_commit_sha_check", sha("merge_commit_sha")),
    tenantIsolation(),
  ],
);

/**
 * A pull request's status transitions (FR-4.5, OQ-109): one row per `git.pull_request` action with the status
 * after it. Append-only for the app role (migration 0014).
 */
export const pullRequestStatusHistory = pgTable(
  "pull_request_status_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    pullRequestId: uuid("pull_request_id").notNull(),
    action: text("action").notNull(),
    status: text("status").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    /** The `project_events` row it came from; no foreign key, so history outlives event retention (NFR-14). */
    eventId: uuid("event_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "pull_request_status_history_pull_request_fk",
      columns: [t.pullRequestId, t.projectId, t.organizationId],
      foreignColumns: [pullRequests.id, pullRequests.projectId, pullRequests.organizationId],
    }),
    index("pull_request_status_history_pull_request_idx").on(t.pullRequestId, t.occurredAt),
    check("pull_request_status_history_action_check", oneOf("action", PULL_REQUEST_ACTIONS)),
    check("pull_request_status_history_status_check", oneOf("status", PULL_REQUEST_STATUSES)),
    tenantIsolation(),
  ],
);

/** A release of a repository (OQ-039); which commits it contains is worked out from its target (OQ-018, T-044). */
export const releases = pgTable(
  "releases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    repositoryId: uuid("repository_id").notNull(),
    tag: text("tag").notNull(),
    name: text("name"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    /** Branch or commit the release was cut from, as the provider sends it. */
    targetCommitish: text("target_commitish"),
    targetCommitSha: text("target_commit_sha"),
    url: text("url"),
    ...timestamps,
  },
  (t) => [
    repositoryFk("releases", t),
    unique("releases_id_project_organization_key").on(t.id, t.projectId, t.organizationId),
    unique("releases_repository_tag_key").on(t.repositoryId, t.tag),
    check("releases_tag_check", sql`tag <> ''`),
    check("releases_target_commit_sha_check", sha("target_commit_sha")),
    tenantIsolation(),
    // Release notes reach the client portal (FR-6.5); commits and pull requests never do (BR-014).
    shareRead(null),
  ],
);

/**
 * The commits a release contains (T-044, OQ-018, OQ-145): of the shas the platform knows in the repository (its
 * commits, merge commits, merged branch heads), those reachable from the release tag when it was processed. A sha
 * is recorded with the earliest release found to contain it; no foreign key to `commits`, as a merge commit may
 * be known only from its pull request.
 */
export const releaseCommits = pgTable(
  "release_commits",
  {
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    repositoryId: uuid("repository_id").notNull(),
    releaseId: uuid("release_id").notNull(),
    sha: text("sha").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "release_commits_release_fk",
      columns: [t.releaseId, t.projectId, t.organizationId],
      foreignColumns: [releases.id, releases.projectId, releases.organizationId],
    }).onDelete("cascade"),
    unique("release_commits_repository_sha_key").on(t.repositoryId, t.sha),
    index("release_commits_release_idx").on(t.releaseId),
    check("release_commits_sha_check", sha("sha")),
    tenantIsolation(),
  ],
);

/** Columns every task link table has; the item column is added per table. */
const taskLinkColumns = () => ({
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull(),
  projectId: uuid("project_id").notNull(),
  taskId: uuid("task_id").notNull(),
  source: text("source").notNull(),
  /** A manual removal: naming conventions never re-link this task to this item (OQ-101). */
  suppressed: boolean("suppressed").notNull().default(false),
  createdBy: uuid("created_by")
    .default(sql`app.current_user_id()`)
    .references(() => users.id),
  ...timestamps,
});

interface TaskLink {
  organizationId: AnyPgColumn;
  projectId: AnyPgColumn;
  taskId: AnyPgColumn;
}

/** One row per task and item, the strongest source kept (OQ-101); task and item in the same project. */
const taskLinkConstraints = (
  name: string,
  t: TaskLink,
  item: AnyPgColumn,
  target: typeof commits | typeof pullRequests | typeof branches,
) => [
  foreignKey({
    name: `${name}_task_fk`,
    columns: [t.taskId, t.projectId, t.organizationId],
    foreignColumns: [tasks.id, tasks.projectId, tasks.organizationId],
  }),
  foreignKey({
    name: `${name}_item_fk`,
    columns: [item, t.projectId, t.organizationId],
    foreignColumns: [target.id, target.projectId, target.organizationId],
  }),
  unique(`${name}_task_item_key`).on(t.taskId, item),
  index(`${name}_item_idx`).on(item),
  check(`${name}_source_check`, oneOf("source", GIT_LINK_SOURCES)),
  check(`${name}_suppressed_check`, sql`not suppressed or source = 'manual'`),
  tenantIsolation(),
];

export const taskCommits = pgTable(
  "task_commits",
  { ...taskLinkColumns(), commitId: uuid("commit_id").notNull() },
  (t) => taskLinkConstraints("task_commits", t, t.commitId, commits),
);

export const taskPullRequests = pgTable(
  "task_pull_requests",
  { ...taskLinkColumns(), pullRequestId: uuid("pull_request_id").notNull() },
  (t) => taskLinkConstraints("task_pull_requests", t, t.pullRequestId, pullRequests),
);

/** A task tied to a branch, e.g. by its name, before any pull request exists (OQ-109, FR-4.9). */
export const taskBranches = pgTable(
  "task_branches",
  { ...taskLinkColumns(), branchId: uuid("branch_id").notNull() },
  (t) => taskLinkConstraints("task_branches", t, t.branchId, branches),
);

/** A technical decision tied to the commit or pull request that implements it (FR-2.12, OQ-109). */
export const decisionChanges = pgTable(
  "decision_changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    decisionId: uuid("decision_id").notNull(),
    commitId: uuid("commit_id"),
    pullRequestId: uuid("pull_request_id"),
    source: text("source").notNull().default("manual"),
    createdBy: uuid("created_by")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "decision_changes_decision_fk",
      columns: [t.decisionId, t.projectId, t.organizationId],
      foreignColumns: [
        technicalDecisions.id,
        technicalDecisions.projectId,
        technicalDecisions.organizationId,
      ],
    }),
    foreignKey({
      name: "decision_changes_commit_fk",
      columns: [t.commitId, t.projectId, t.organizationId],
      foreignColumns: [commits.id, commits.projectId, commits.organizationId],
    }),
    foreignKey({
      name: "decision_changes_pull_request_fk",
      columns: [t.pullRequestId, t.projectId, t.organizationId],
      foreignColumns: [pullRequests.id, pullRequests.projectId, pullRequests.organizationId],
    }),
    // NULLs are distinct, so each key only constrains the rows that name that kind of change.
    unique("decision_changes_decision_commit_key").on(t.decisionId, t.commitId),
    unique("decision_changes_decision_pull_request_key").on(t.decisionId, t.pullRequestId),
    index("decision_changes_commit_idx").on(t.commitId),
    index("decision_changes_pull_request_idx").on(t.pullRequestId),
    check("decision_changes_target_check", sql`num_nonnulls(commit_id, pull_request_id) = 1`),
    check("decision_changes_source_check", oneOf("source", DECISION_CHANGE_SOURCES)),
    tenantIsolation(),
  ],
);

/** How an implementation summary arrived (OQ-149): a person's REST call, or an agent (MCP, API token, hook event). */
export const IMPLEMENTATION_SUMMARY_VIA = ["user", "agent"] as const;

/**
 * What an agent or developer says it implemented for a task (T-065, FR-8.7, OQ-149). The same summary through MCP,
 * REST or an `implementation.summary` event is one row: `digest` covers the text, the sorted commit shas and the
 * pull request number. Pull request and commits are kept as the summary names them and resolved against the git
 * records when read, so activity that arrives later still links.
 */
export const implementationSummaries = pgTable(
  "implementation_summaries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    taskId: uuid("task_id").notNull(),
    /** The repository of the event it came from; null through MCP / REST. */
    repositoryId: uuid("repository_id").references(() => repositories.id),
    summary: text("summary").notNull(),
    changedFiles: text("changed_files").array().notNull().default(sql`'{}'::text[]`),
    pullRequestNumber: integer("pull_request_number"),
    /** Sorted, distinct. */
    commitShas: text("commit_shas").array().notNull().default(sql`'{}'::text[]`),
    /** SHA-256 (hex) of the summary's identity (OQ-149). */
    digest: text("digest").notNull(),
    /** The event it was first stored from; null through REST. */
    eventId: uuid("event_id"),
    createdVia: text("created_via").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "implementation_summaries_task_fk",
      columns: [t.taskId, t.projectId, t.organizationId],
      foreignColumns: [tasks.id, tasks.projectId, tasks.organizationId],
    }).onDelete("cascade"),
    unique("implementation_summaries_task_digest_key").on(t.taskId, t.digest),
    index("implementation_summaries_project_idx").on(t.projectId),
    check("implementation_summaries_created_via_check", oneOf("created_via", IMPLEMENTATION_SUMMARY_VIA)),
    check(
      "implementation_summaries_pull_request_check",
      sql`pull_request_number is null or pull_request_number > 0`,
    ),
    tenantIsolation(),
  ],
);
