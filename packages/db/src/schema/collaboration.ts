// Requirements with versions, change requests, design references, approvals, QA results and project shares
// (T-026, FR-2.3, FR-2.8, FR-2.9, FR-2.11, FR-10.3, FR-10.4; OQ-011, OQ-012, OQ-037, OQ-052). Release 4 builds
// the services and screens on these tables. RLS: OQ-004; a share is also readable by the organization it is
// shared with (migration 0011).
import { sql } from "drizzle-orm";
import {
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
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { oneOf, shareRead, tenantIsolation, timestamps } from "./shared.js";
import { TASK_PRIORITIES, tasks } from "./tasks.js";
import { organizations, projects, users } from "./tenancy.js";

export const REQUIREMENT_STATUSES = [
  "draft",
  "in_review",
  "approved",
  "implemented",
  "verified",
  "obsolete",
] as const;
/** Where a requirement, change request or design reference stands in the approval workflow (OQ-037). */
export const APPROVAL_STATES = ["not_requested", "pending", "approved", "rejected"] as const;
export const CHANGE_REQUEST_STATUSES = [
  "draft",
  "submitted",
  "approved",
  "rejected",
  "implemented",
  "withdrawn",
] as const;
/** Who raised a change request (T-081, OQ-177). */
export const CHANGE_REQUEST_ORIGINS = ["user", "agent", "share"] as const;
/** What an approval decides on (OQ-037); same values as `APPROVAL_TARGETS` in @pip/domain. */
export const APPROVAL_ENTITY_TYPES = [
  "requirement",
  "change_request",
  "deliverable",
  "design_reference",
] as const;
/** `internal`: a member of the project's organization; `client`: a shared-with organization (FR-10.4). */
export const APPROVAL_TYPES = ["internal", "client"] as const;
export const APPROVAL_STATUSES = ["pending", "approved", "rejected", "withdrawn"] as const;
export const QA_TEST_STATUSES = ["planned", "in_progress", "completed"] as const;
export const QA_RESULTS = ["passed", "failed", "blocked", "skipped"] as const;
/** Flags a share carries (FR-10.4, OQ-052); same values as `SHARE_PERMISSIONS` in @pip/domain. */
export const SHARE_PERMISSION_FLAGS = [
  "read_only",
  "task_visibility",
  "document_visibility",
  "approval",
  "comment",
] as const;

/** One requirement (FR-2.3). `version` is the latest row of `requirement_versions`. */
export const requirements = pgTable(
  "requirements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    /** Requirement code, unique in the project, e.g. `REQ-12`. */
    code: text("code").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    status: text("status").notNull().default("draft"),
    version: integer("version").notNull().default(1),
    priority: text("priority"),
    acceptanceCriteria: text("acceptance_criteria").notNull().default(""),
    approvalStatus: text("approval_status").notNull().default("not_requested"),
    createdBy: uuid("created_by")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "requirements_project_fk",
      columns: [t.projectId, t.organizationId],
      foreignColumns: [projects.id, projects.organizationId],
    }),
    unique("requirements_id_project_organization_key").on(t.id, t.projectId, t.organizationId),
    unique("requirements_project_code_key").on(t.projectId, t.code),
    check("requirements_code_check", sql`code ~ '^[A-Za-z][A-Za-z0-9_.-]*$'`),
    check("requirements_status_check", oneOf("status", REQUIREMENT_STATUSES)),
    check("requirements_priority_check", oneOf("priority", TASK_PRIORITIES)),
    check("requirements_approval_status_check", oneOf("approval_status", APPROVAL_STATES)),
    check("requirements_version_check", sql`version >= 1`),
    tenantIsolation(),
    // A share with `approval` reads a requirement once it has an approved version or a client approval is asked
    // of its latest version: what a client approves or asks to change (T-081, OQ-178).
    pgPolicy("share_read", {
      for: "select",
      using: sql`app.share_allows(project_id, 'approval') and (
        exists (select 1 from requirement_versions v
          where v.requirement_id = requirements.id and v.approval_status = 'approved')
        or exists (select 1 from approvals a
          where a.entity_type = 'requirement' and a.entity_id = requirements.id
            and a.entity_version = requirements.version and a.approval_type = 'client' and a.status = 'pending'))`,
    }),
  ],
);

/**
 * One row per requirement version. A version may still change while it is not approved; once
 * `approval_status = 'approved'` the row is frozen: a trigger refuses UPDATE and DELETE (migration 0011).
 */
export const requirementVersions = pgTable(
  "requirement_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    requirementId: uuid("requirement_id").notNull(),
    version: integer("version").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    acceptanceCriteria: text("acceptance_criteria").notNull(),
    priority: text("priority"),
    status: text("status").notNull(),
    approvalStatus: text("approval_status").notNull().default("not_requested"),
    approvedBy: uuid("approved_by").references(() => users.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    changedBy: uuid("changed_by")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    /** The approved change request this version came from (T-081, FR-5.9); null for a direct edit. */
    changeRequestId: uuid("change_request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "requirement_versions_requirement_fk",
      columns: [t.requirementId, t.projectId, t.organizationId],
      foreignColumns: [requirements.id, requirements.projectId, requirements.organizationId],
    }),
    foreignKey({
      name: "requirement_versions_change_request_fk",
      columns: [t.changeRequestId, t.projectId, t.organizationId],
      foreignColumns: [changeRequests.id, changeRequests.projectId, changeRequests.organizationId],
    }),
    unique("requirement_versions_requirement_version_key").on(t.requirementId, t.version),
    check("requirement_versions_version_check", sql`version >= 1`),
    check("requirement_versions_status_check", oneOf("status", REQUIREMENT_STATUSES)),
    check("requirement_versions_priority_check", oneOf("priority", TASK_PRIORITIES)),
    check("requirement_versions_approval_status_check", oneOf("approval_status", APPROVAL_STATES)),
    check(
      "requirement_versions_approved_check",
      sql`(approval_status = 'approved') = (approved_at is not null)`,
    ),
    tenantIsolation(),
    // A share with `approval` reads approved versions and the version a client approval is asked of (OQ-178).
    pgPolicy("share_read", {
      for: "select",
      using: sql`app.share_allows(project_id, 'approval') and (approval_status = 'approved'
        or exists (select 1 from approvals a
          where a.entity_type = 'requirement' and a.entity_id = requirement_versions.requirement_id
            and a.entity_version = requirement_versions.version and a.approval_type = 'client'))`,
    }),
  ],
);

/**
 * An explicit link between a requirement and a task of the same project (T-080, FR-5.11, OQ-152). Removing the
 * requirement or the task removes its links.
 */
export const requirementTaskLinks = pgTable(
  "requirement_task_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    requirementId: uuid("requirement_id").notNull(),
    taskId: uuid("task_id").notNull(),
    createdBy: uuid("created_by")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "requirement_task_links_requirement_fk",
      columns: [t.requirementId, t.projectId, t.organizationId],
      foreignColumns: [requirements.id, requirements.projectId, requirements.organizationId],
    }).onDelete("cascade"),
    foreignKey({
      name: "requirement_task_links_task_fk",
      columns: [t.taskId, t.projectId, t.organizationId],
      foreignColumns: [tasks.id, tasks.projectId, tasks.organizationId],
    }).onDelete("cascade"),
    unique("requirement_task_links_requirement_task_key").on(t.requirementId, t.taskId),
    index("requirement_task_links_task_idx").on(t.taskId),
    tenantIsolation(),
  ],
);

/** A change request against the agreed scope (OQ-011); code `CR-<n>` per project. */
export const changeRequests = pgTable(
  "change_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    code: text("code").notNull(),
    requirementId: uuid("requirement_id"),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    reason: text("reason").notNull().default(""),
    /** What the change affects: a list of `{ entity_type, entity_id?, note? }` (OQ-011). */
    impact: jsonb("impact").notNull().default([]),
    /**
     * The requirement content the change asks for: any of `title`, `description`, `acceptance_criteria`,
     * `priority` (T-081, OQ-176). Approving the change request makes it the requirement's next version.
     */
    proposed: jsonb("proposed"),
    /** The requirement version the proposal starts from; approval needs it to be the latest still. */
    baseVersion: integer("base_version"),
    status: text("status").notNull().default("draft"),
    createdBy: uuid("created_by")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    /** `user` (REST), `agent` (MCP, agent-generated until a person submits it, BR-012) or `share` (a client). */
    createdVia: text("created_via").notNull().default("user"),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "change_requests_project_fk",
      columns: [t.projectId, t.organizationId],
      foreignColumns: [projects.id, projects.organizationId],
    }),
    foreignKey({
      name: "change_requests_requirement_fk",
      columns: [t.requirementId, t.projectId, t.organizationId],
      foreignColumns: [requirements.id, requirements.projectId, requirements.organizationId],
    }),
    unique("change_requests_id_project_organization_key").on(t.id, t.projectId, t.organizationId),
    unique("change_requests_project_code_key").on(t.projectId, t.code),
    check("change_requests_code_check", sql`code ~ '^CR-[1-9][0-9]*$'`),
    check("change_requests_status_check", oneOf("status", CHANGE_REQUEST_STATUSES)),
    check("change_requests_impact_check", sql`jsonb_typeof(impact) = 'array'`),
    check("change_requests_proposed_check", sql`proposed is null or jsonb_typeof(proposed) = 'object'`),
    check("change_requests_base_version_check", sql`base_version is null or base_version >= 1`),
    check("change_requests_created_via_check", oneOf("created_via", CHANGE_REQUEST_ORIGINS)),
    tenantIsolation(),
    // Drafts stay internal (T-082).
    shareRead(null, "status <> 'draft'"),
    // A client with `approval` (not `read_only`) raises a change request, submitted at once (T-081, OQ-178).
    pgPolicy("share_insert", {
      for: "insert",
      withCheck: sql`app.share_writes(project_id, 'approval') and organization_id = app.share_organization_id()
        and status = 'submitted' and created_by = app.current_user_id() and created_via = 'share'`,
    }),
  ],
);

/**
 * A link to a design (Figma or any URL) for a requirement or task; no design-tool API (OQ-012). `version` counts
 * edits for `If-Match` (T-083, OQ-157).
 */
export const designReferences = pgTable(
  "design_references",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    title: text("title").notNull(),
    url: text("url").notNull(),
    requirementId: uuid("requirement_id"),
    taskId: uuid("task_id"),
    approvalStatus: text("approval_status").notNull().default("not_requested"),
    version: integer("version").notNull().default(1),
    createdBy: uuid("created_by")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    ...timestamps,
  },
  (t) => [
    unique("design_references_id_project_organization_key").on(t.id, t.projectId, t.organizationId),
    foreignKey({
      name: "design_references_project_fk",
      columns: [t.projectId, t.organizationId],
      foreignColumns: [projects.id, projects.organizationId],
    }),
    foreignKey({
      name: "design_references_requirement_fk",
      columns: [t.requirementId, t.projectId, t.organizationId],
      foreignColumns: [requirements.id, requirements.projectId, requirements.organizationId],
    }),
    foreignKey({
      name: "design_references_task_fk",
      columns: [t.taskId, t.projectId, t.organizationId],
      foreignColumns: [tasks.id, tasks.projectId, tasks.organizationId],
    }),
    index("design_references_project_idx").on(t.projectId),
    check("design_references_url_check", sql`url ~ '^https?://'`),
    check("design_references_approval_status_check", oneOf("approval_status", APPROVAL_STATES)),
    check("design_references_version_check", sql`version >= 1`),
    tenantIsolation(),
  ],
);

/** Design feedback: a comment on a design reference, oldest first (T-083, FR-6.3, OQ-158). */
export const designReferenceComments = pgTable(
  "design_reference_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    designReferenceId: uuid("design_reference_id").notNull(),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id),
    body: text("body").notNull(),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "design_reference_comments_reference_fk",
      columns: [t.designReferenceId, t.projectId, t.organizationId],
      foreignColumns: [designReferences.id, designReferences.projectId, designReferences.organizationId],
    }).onDelete("cascade"),
    index("design_reference_comments_reference_idx").on(t.designReferenceId),
    tenantIsolation(),
  ],
);

/**
 * A request for approval and its decision (FR-2.9, OQ-037). The target is `(entity_type, entity_id)`; the
 * service checks it exists in the same project. `entity_version` names the requirement version decided on.
 */
export const approvals = pgTable(
  "approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    entityVersion: integer("entity_version"),
    approvalType: text("approval_type").notNull().default("internal"),
    status: text("status").notNull().default("pending"),
    requestedBy: uuid("requested_by")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    /** Who decided; may be a member of a shared-with organization for a `client` approval. */
    approverId: uuid("approver_id").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    comment: text("comment"),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "approvals_project_fk",
      columns: [t.projectId, t.organizationId],
      foreignColumns: [projects.id, projects.organizationId],
    }),
    index("approvals_entity_idx").on(t.entityType, t.entityId),
    check("approvals_entity_type_check", oneOf("entity_type", APPROVAL_ENTITY_TYPES)),
    check("approvals_approval_type_check", oneOf("approval_type", APPROVAL_TYPES)),
    check("approvals_status_check", oneOf("status", APPROVAL_STATUSES)),
    check(
      "approvals_decision_check",
      sql`(status in ('approved', 'rejected')) = (decided_at is not null and approver_id is not null)`,
    ),
    check(
      "approvals_entity_version_check",
      sql`entity_version is null or (entity_type = 'requirement' and entity_version >= 1)`,
    ),
    tenantIsolation(),
    // Approvals asked of the client only (T-082).
    shareRead(null, "approval_type = 'client'"),
    // A client's change request asks the project's organization for its decision (T-081, OQ-178).
    pgPolicy("share_insert", {
      for: "insert",
      withCheck: sql`app.share_writes(project_id, 'approval') and organization_id = app.share_organization_id()
        and approval_type = 'internal' and entity_type = 'change_request' and status = 'pending'
        and requested_by = app.current_user_id() and approver_id is null`,
    }),
    // A client decides an approval asked of it, once (T-081, OQ-178).
    pgPolicy("share_update", {
      for: "update",
      using: sql`app.share_writes(project_id, 'approval') and approval_type = 'client' and status = 'pending'`,
      withCheck: sql`app.share_writes(project_id, 'approval') and approval_type = 'client'
        and status in ('approved', 'rejected') and approver_id = app.current_user_id()`,
    }),
  ],
);

/**
 * A QA test of a task and/or a requirement (FR-2.8); `result` is set once the test is completed, and a completed
 * result is final. `bug_task_id` is the bug filed from a failed result (T-084, OQ-163).
 */
export const qaResults = pgTable(
  "qa_results",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    taskId: uuid("task_id"),
    requirementId: uuid("requirement_id"),
    /** What was tested, e.g. the scenario name. */
    title: text("title").notNull(),
    testStatus: text("test_status").notNull().default("planned"),
    result: text("result"),
    notes: text("notes").notNull().default(""),
    testerId: uuid("tester_id")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    testedAt: timestamp("tested_at", { withTimezone: true }),
    /** The bug (a task `type = bug`) filed from this failed result (OQ-163). */
    bugTaskId: uuid("bug_task_id"),
    /** Counts every write, for `If-Match` (T-084). */
    version: integer("version").notNull().default(1),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "qa_results_project_fk",
      columns: [t.projectId, t.organizationId],
      foreignColumns: [projects.id, projects.organizationId],
    }),
    foreignKey({
      name: "qa_results_task_fk",
      columns: [t.taskId, t.projectId, t.organizationId],
      foreignColumns: [tasks.id, tasks.projectId, tasks.organizationId],
    }),
    foreignKey({
      name: "qa_results_requirement_fk",
      columns: [t.requirementId, t.projectId, t.organizationId],
      foreignColumns: [requirements.id, requirements.projectId, requirements.organizationId],
    }),
    foreignKey({
      name: "qa_results_bug_task_fk",
      columns: [t.bugTaskId, t.projectId, t.organizationId],
      foreignColumns: [tasks.id, tasks.projectId, tasks.organizationId],
    }),
    index("qa_results_task_idx").on(t.taskId),
    index("qa_results_requirement_idx").on(t.requirementId),
    uniqueIndex("qa_results_bug_task_key").on(t.bugTaskId),
    check("qa_results_bug_check", sql`bug_task_id is null or result = 'failed'`),
    check("qa_results_version_check", sql`version >= 1`),
    check("qa_results_target_check", sql`task_id is not null or requirement_id is not null`),
    check("qa_results_test_status_check", oneOf("test_status", QA_TEST_STATUSES)),
    check("qa_results_result_check", oneOf("result", QA_RESULTS)),
    check("qa_results_completed_check", sql`(test_status = 'completed') = (result is not null)`),
    check("qa_results_tested_at_check", sql`test_status <> 'completed' or tested_at is not null`),
    tenantIsolation(),
  ],
);

/**
 * A project shared with another organization (FR-10.3, FR-10.4, OQ-052). `organization_id` is the project's
 * organization, which manages the share; the shared-with organization may read its own shares. One live
 * share per project and organization; revoking sets `revoked_at`.
 */
export const projectShares = pgTable(
  "project_shares",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    sharedWithOrganizationId: uuid("shared_with_organization_id")
      .notNull()
      .references(() => organizations.id),
    permissions: text("permissions").array().notNull(),
    createdBy: uuid("created_by")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => users.id),
  },
  (t) => [
    foreignKey({
      name: "project_shares_project_fk",
      columns: [t.projectId, t.organizationId],
      foreignColumns: [projects.id, projects.organizationId],
    }),
    uniqueIndex("project_shares_live_key")
      .on(t.projectId, t.sharedWithOrganizationId)
      .where(sql`revoked_at is null`),
    index("project_shares_shared_with_idx").on(t.sharedWithOrganizationId),
    check("project_shares_other_organization_check", sql`shared_with_organization_id <> organization_id`),
    check(
      "project_shares_permissions_check",
      sql.raw(
        `cardinality(permissions) >= 1 and permissions <@ array[${SHARE_PERMISSION_FLAGS.map((p) => `'${p}'`).join(", ")}]::text[]`,
      ),
    ),
    check("project_shares_revoked_check", sql`revoked_by is null or revoked_at is not null`),
    tenantIsolation(),
    pgPolicy("shared_with_read", {
      for: "select",
      using: sql`shared_with_organization_id = app.current_org_id()`,
    }),
  ],
);
