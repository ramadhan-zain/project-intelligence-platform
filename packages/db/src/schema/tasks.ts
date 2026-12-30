// Tasks, task history, comments, dependencies and milestones (T-022, FR-2.2, FR-2.11, FR-2.14, FR-5.5).
// Allowed values and the source key: OQ-008, OQ-009, OQ-013, OQ-043. RLS: OQ-004.
import { CANONICAL_TASK_STATUSES, TASK_PRIORITIES, TASK_TYPES } from "@pip/contracts";
import { sql } from "drizzle-orm";
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { projectEvents } from "./events.js";
import { oneOf, shareRead, tenantIsolation, timestamps } from "./shared.js";
import { organizationMembers, projects, repositoryIntegrations, users } from "./tenancy.js";

// Values of the canonical task (docs/fsd/adapter-contract.md), owned by `@pip/contracts` (T-011).
export { TASK_PRIORITIES, TASK_TYPES };
export const MILESTONE_STATUSES = ["planned", "active", "completed", "cancelled"] as const;
/** `source` and `source_type` of a platform-native task. */
export const PLATFORM_SOURCE = "platform";

export const milestones = pgTable(
  "milestones",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    targetDate: date("target_date"),
    status: text("status").notNull().default("planned"),
    position: integer("position").notNull().default(0),
    /** Optimistic concurrency for `PATCH` with `If-Match` (T-117). */
    version: integer("version").notNull().default(1),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "milestones_project_fk",
      columns: [t.projectId, t.organizationId],
      foreignColumns: [projects.id, projects.organizationId],
    }),
    unique("milestones_id_project_organization_key").on(t.id, t.projectId, t.organizationId),
    index("milestones_project_idx").on(t.projectId),
    check("milestones_status_check", oneOf("status", MILESTONE_STATUSES)),
    tenantIsolation(),
    shareRead(null),
  ],
);

/** Write through `createTask` / `updateTask` (src/tasks.ts) so every change gets a version row (FR-5.5). */
/** How a task change came (`task_versions.via`). */
export const WRITE_VIA = ["user", "agent", "source"] as const;

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    /** Integration the task comes from; null for a platform-native task. */
    integrationId: uuid("integration_id"),
    /** Key of the task source. Per integration: two repositories may both have a `TASK-1` (FR-1.7, OQ-043). */
    source: text("source")
      .notNull()
      .generatedAlwaysAs(sql.raw(`coalesce(integration_id::text, '${PLATFORM_SOURCE}')`)),
    externalId: text("external_id"),
    title: text("title").notNull(),
    description: text("description"),
    type: text("type").notNull().default("task"),
    status: text("status").notNull().default("backlog"),
    /** Status as written in the source (FR-3.10); null for a platform-native task. */
    originalStatus: text("original_status"),
    priority: text("priority"),
    labels: text("labels").array().notNull().default(sql`'{}'::text[]`),
    assigneeId: uuid("assignee_id"),
    /** Assignee as the source names it; not matched to a platform user (OQ-113). */
    assigneeExternalId: text("assignee_external_id"),
    /** External id of the parent task at the same source (OQ-113). */
    parentExternalId: text("parent_external_id"),
    milestoneId: uuid("milestone_id"),
    startDate: date("start_date"),
    dueDate: date("due_date"),
    sourceType: text("source_type").notNull().default(PLATFORM_SOURCE),
    sourcePath: text("source_path"),
    sourceReference: text("source_reference"),
    sourceUrl: text("source_url"),
    /** Version or commit at the source (FR-2.14). */
    sourceVersion: text("source_version"),
    sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    /** Last change by an AI agent (MCP, or REST with an API token); agent-generated until accepted (BR-012, OQ-050). */
    agentChangedAt: timestamp("agent_changed_at", { withTimezone: true }),
    /** The person who accepted the last agent change; cleared by the next one. */
    acceptedBy: uuid("accepted_by").references(() => users.id),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    check("tasks_accepted_check", sql`accepted_at is null or agent_changed_at is not null`),
    foreignKey({
      name: "tasks_project_fk",
      columns: [t.projectId, t.organizationId],
      foreignColumns: [projects.id, projects.organizationId],
    }),
    foreignKey({
      name: "tasks_integration_fk",
      columns: [t.integrationId, t.projectId, t.organizationId],
      foreignColumns: [
        repositoryIntegrations.id,
        repositoryIntegrations.projectId,
        repositoryIntegrations.organizationId,
      ],
    }),
    foreignKey({
      name: "tasks_milestone_fk",
      columns: [t.milestoneId, t.projectId, t.organizationId],
      foreignColumns: [milestones.id, milestones.projectId, milestones.organizationId],
    }),
    // The assignee is a member of the task's organization.
    foreignKey({
      name: "tasks_assignee_fk",
      columns: [t.organizationId, t.assigneeId],
      foreignColumns: [organizationMembers.organizationId, organizationMembers.userId],
    }),
    unique("tasks_id_project_organization_key").on(t.id, t.projectId, t.organizationId),
    unique("tasks_project_source_external_key").on(t.projectId, t.source, t.externalId),
    check("tasks_type_check", oneOf("type", TASK_TYPES)),
    check("tasks_status_check", oneOf("status", CANONICAL_TASK_STATUSES)),
    shareRead("task_visibility"),
    check("tasks_priority_check", oneOf("priority", TASK_PRIORITIES)),
    check(
      "tasks_source_type_check",
      sql.raw(`(integration_id is null) = (source_type = '${PLATFORM_SOURCE}')`),
    ),
    // A synchronized task is identified and traceable at its source (FR-2.14).
    check(
      "tasks_source_reference_check",
      sql`integration_id is null or (external_id is not null and source_reference is not null)`,
    ),
    // Platform-native tasks only: a source's own dates are stored as they are (OQ-035).
    check(
      "tasks_dates_check",
      sql`integration_id is not null or start_date is null or due_date is null or due_date >= start_date`,
    ),
    tenantIsolation(),
  ],
);

/** One row per task version, holding the task as of that version; version 1 is the creation (FR-5.5). */
export const taskVersions = pgTable(
  "task_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    taskId: uuid("task_id").notNull(),
    version: integer("version").notNull(),
    /** Status at this version, also in `snapshot`; the Gantt derives a start date from it (OQ-035). */
    status: text("status").notNull(),
    changedFields: text("changed_fields").array().notNull(),
    snapshot: jsonb("snapshot").notNull(),
    /** Acting user of the tenant context; null for a system job. */
    changedBy: uuid("changed_by")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    /** The event that made this version; null for a platform write. Orders a field's next change (OQ-112). */
    eventId: uuid("event_id"),
    /** How the change came: a person, an AI agent (BR-012, OQ-050) or the task's source (an event). */
    via: text("via").notNull().default("user"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "task_versions_event_fk",
      columns: [t.eventId, t.projectId, t.organizationId],
      foreignColumns: [projectEvents.id, projectEvents.projectId, projectEvents.organizationId],
    }),
    foreignKey({
      name: "task_versions_task_fk",
      columns: [t.taskId, t.projectId, t.organizationId],
      foreignColumns: [tasks.id, tasks.projectId, tasks.organizationId],
    }),
    unique("task_versions_task_version_key").on(t.taskId, t.version),
    check("task_versions_via_check", oneOf("via", WRITE_VIA)),
    tenantIsolation(),
  ],
);

export const taskComments = pgTable(
  "task_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    taskId: uuid("task_id").notNull(),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id),
    body: text("body").notNull(),
    /** Written by an AI agent: agent-generated until a person accepts it (BR-012, OQ-050). */
    createdVia: text("created_via").notNull().default("user"),
    acceptedBy: uuid("accepted_by").references(() => users.id),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    check("task_comments_created_via_check", oneOf("created_via", ["user", "agent"])),
    check("task_comments_accepted_check", sql`accepted_at is null or created_via = 'agent'`),
    foreignKey({
      name: "task_comments_task_fk",
      columns: [t.taskId, t.projectId, t.organizationId],
      foreignColumns: [tasks.id, tasks.projectId, tasks.organizationId],
    }),
    index("task_comments_task_idx").on(t.taskId),
    tenantIsolation(),
  ],
);

/** `blocking_task_id` blocks `blocked_task_id`; both in one project (OQ-043). Cycles are refused by the API (T-034). */
export const taskDependencies = pgTable(
  "task_dependencies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    blockingTaskId: uuid("blocking_task_id").notNull(),
    blockedTaskId: uuid("blocked_task_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "task_dependencies_blocking_fk",
      columns: [t.blockingTaskId, t.projectId, t.organizationId],
      foreignColumns: [tasks.id, tasks.projectId, tasks.organizationId],
    }),
    foreignKey({
      name: "task_dependencies_blocked_fk",
      columns: [t.blockedTaskId, t.projectId, t.organizationId],
      foreignColumns: [tasks.id, tasks.projectId, tasks.organizationId],
    }),
    unique("task_dependencies_pair_key").on(t.blockingTaskId, t.blockedTaskId),
    index("task_dependencies_blocked_idx").on(t.blockedTaskId),
    check("task_dependencies_self_check", sql`blocking_task_id <> blocked_task_id`),
    tenantIsolation(),
  ],
);
