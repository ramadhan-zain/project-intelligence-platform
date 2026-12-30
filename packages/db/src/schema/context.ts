// Context cache (T-061, FR-7.8, NFR-4, OQ-147). A project's input records are grouped into kinds; triggers on
// every table of a kind (migration 0025) bump the project's version of that kind in the same transaction as the
// change. A cached answer keeps the versions of the kinds it read and is served only while they are unchanged and
// it is younger than the cache's time to live, so a change invalidates exactly the answers that read it.
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { oneOf, tenantIsolation } from "./shared.js";
import { organizations, projects } from "./tenancy.js";

/** What a context answer can read, by kind of record (the triggers' argument). */
export const CONTEXT_KINDS = [
  "project",
  "tasks",
  "documents",
  "decisions",
  "requirements",
  "git",
  "activity",
] as const;

/**
 * The tables whose changes bump each kind (the triggers of migration 0025), plus `projects` itself for `project`.
 * Not watched: `task_versions` (written with its task), `audit_log`, `dead_letter_events`, `sync_runs`,
 * `integration_secrets`, `integration_tokens`, `implementation_summaries`, `design_reference_comments` (no context
 * answer reads them).
 */
export const CONTEXT_KIND_TABLES: Record<(typeof CONTEXT_KINDS)[number], readonly string[]> = {
  project: ["repositories", "repository_integrations", "milestones", "project_members", "project_shares"],
  tasks: ["tasks", "task_dependencies", "task_comments"],
  git: [
    "commits",
    "branches",
    "pull_requests",
    "pull_request_status_history",
    "releases",
    "release_commits",
    "task_commits",
    "task_branches",
    "task_pull_requests",
  ],
  documents: ["documents", "document_versions", "document_links"],
  decisions: ["technical_decisions", "decision_changes"],
  requirements: [
    "requirements",
    "requirement_versions",
    "requirement_task_links",
    "approvals",
    "change_requests",
    "qa_results",
    "design_references",
  ],
  activity: ["project_events", "sync_results", "sync_conflicts"],
};

/**
 * The project's version of each kind. No foreign keys: the triggers also write it while a cascaded delete removes
 * the project or its organization, and a row of a deleted project is never read again.
 */
export const contextVersions = pgTable(
  "context_versions",
  {
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    kind: text("kind").notNull(),
    version: bigint("version", { mode: "number" }).notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("context_versions_project_kind_key").on(t.projectId, t.kind),
    check("context_versions_kind_check", oneOf("kind", CONTEXT_KINDS)),
    tenantIsolation(),
    // A client's change request or decision (T-081, OQ-178) bumps the shared project's `requirements` version:
    // the version trigger runs as the caller, in the shared-with organization's transaction.
    pgPolicy("share_bump", {
      for: "all",
      using: sql`organization_id = app.share_organization_id() and project_id = app.current_share_project_id()
        and kind = 'requirements'`,
      withCheck: sql`organization_id = app.share_organization_id() and project_id = app.current_share_project_id()
        and kind = 'requirements'`,
    }),
  ],
);

/** One cached answer per operation, input and caller standing; replaced when it is recomputed. */
export const contextCache = pgTable(
  "context_cache",
  {
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    operation: text("operation").notNull(),
    /** SHA-256 of the operation's normalized input. */
    inputHash: text("input_hash").notNull(),
    /** SHA-256 of what the caller may see: user, organization and project roles, shares, project visibility. */
    standingHash: text("standing_hash").notNull(),
    /** The versions of the kinds the answer read, when it was computed: `{ "tasks": 3, … }`. */
    inputVersions: jsonb("input_versions").notNull(),
    result: jsonb("result").notNull(),
    hits: integer("hits").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "context_cache_organization_fk",
      columns: [t.organizationId],
      foreignColumns: [organizations.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "context_cache_project_fk",
      columns: [t.projectId, t.organizationId],
      foreignColumns: [projects.id, projects.organizationId],
    }).onDelete("cascade"),
    unique("context_cache_key").on(t.projectId, t.operation, t.inputHash, t.standingHash),
    index("context_cache_project_created_idx").on(t.projectId, t.createdAt),
    check("context_cache_input_hash_check", sql`input_hash ~ '^[0-9a-f]{64}$'`),
    check("context_cache_standing_hash_check", sql`standing_hash ~ '^[0-9a-f]{64}$'`),
    tenantIsolation(),
  ],
);
