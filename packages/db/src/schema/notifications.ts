// In-app notifications (T-086, FR-12.1, FR-12.2; OQ-026, OQ-170 – OQ-172). The notifications job derives them from
// the records the platform keeps anyway (task versions, pull request status history, QA results, requirement
// versions, approvals, milestones), so a notification never stands in for an authoritative record. One row per
// recipient and source (`source_key`), so a rerun adds nothing; one the recipient's settings stop is stored
// `suppressed` and never shown. RLS: OQ-004; the API reads only the caller's own.
import { NOTIFICATION_KINDS } from "@pip/contracts";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { oneOf, tenantIsolation, timestamps } from "./shared.js";
import { organizations, projects, users } from "./tenancy.js";

export { NOTIFICATION_KINDS };

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    /** The recipient. */
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind").notNull(),
    /** What it is about: `task`, `pull_request`, `qa_result`, `requirement`, `approval`, `milestone`. */
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    /** The entity's title when the notification was made. */
    title: text("title").notNull(),
    /** Kind-specific facts, e.g. the requirement version or the approval's target. */
    detail: jsonb("detail").notNull().default({}),
    /** Who caused it, when the record names a person. */
    actorId: uuid("actor_id").references(() => users.id),
    /** The record it was derived from, e.g. `task_versions:<id>`; one notification per recipient and source. */
    sourceKey: text("source_key").notNull(),
    /** When the change happened. */
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    /**
     * Made while the recipient had muted the project or turned the kind off: kept so a later pass over the same
     * window decides nothing again, never shown (OQ-171).
     */
    suppressed: boolean("suppressed").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "notifications_project_fk",
      columns: [t.projectId, t.organizationId],
      foreignColumns: [projects.id, projects.organizationId],
    }),
    unique("notifications_user_source_key").on(t.userId, t.sourceKey),
    index("notifications_user_idx").on(t.organizationId, t.userId, t.occurredAt),
    check("notifications_kind_check", oneOf("kind", NOTIFICATION_KINDS)),
    tenantIsolation(),
  ],
);

/**
 * A user's notification settings in one organization (FR-12.2, OQ-171): one row without a project (kinds the user
 * turned off everywhere) and one per project they changed (muted, or kinds turned off there).
 */
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    /** Null: the user's default for the organization. */
    projectId: uuid("project_id"),
    /** The project sends the user nothing. Only on a project row. */
    muted: boolean("muted").notNull().default(false),
    disabledKinds: text("disabled_kinds").array().notNull().default(sql`'{}'::text[]`),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "notification_preferences_project_fk",
      columns: [t.projectId, t.organizationId],
      foreignColumns: [projects.id, projects.organizationId],
    }).onDelete("cascade"),
    uniqueIndex("notification_preferences_scope_key").on(
      t.organizationId,
      t.userId,
      sql`coalesce(${t.projectId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    check(
      "notification_preferences_kinds_check",
      sql.raw(`disabled_kinds <@ array[${NOTIFICATION_KINDS.map((k) => `'${k}'`).join(", ")}]::text[]`),
    ),
    check("notification_preferences_muted_check", sql`not muted or project_id is not null`),
    tenantIsolation(),
  ],
);

/** How far the notifications job has read each organization's records (OQ-172). */
export const notificationCursors = pgTable(
  "notification_cursors",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organizations.id),
    scannedUntil: timestamp("scanned_until", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  () => [tenantIsolation()],
);
