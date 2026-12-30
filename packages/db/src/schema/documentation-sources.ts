// External documentation sources of a project (T-097, FR-11.7, FR-11.1; OQ-151, OQ-175): a Notion workspace's pages,
// read with the source's own integration token, which is stored encrypted on the row (NFR-7) like an integration
// secret (T-027) and re-encrypted by the same rotation. Not a repository integration: a source belongs to the
// project, and the documents it yields are `external_service` documents keyed `notion:<page id>`.
import { sql } from "drizzle-orm";
import {
  check,
  customType,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { oneOf, tenantIsolation, timestamps } from "./shared.js";
import { projects, users } from "./tenancy.js";

export const DOCUMENTATION_PROVIDERS = ["notion"] as const;
export const DOCUMENTATION_SOURCE_STATUSES = ["pending", "active", "error", "removed"] as const;

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export const documentationSources = pgTable(
  "documentation_sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    provider: text("provider").notNull(),
    name: text("name").notNull(),
    /** Non-secret: page and database ids to read, and a category per parent page id (OQ-151). */
    configuration: jsonb("configuration").notNull().default({}),
    /** Id of the key that encrypted the token (OQ-046). */
    tokenKeyId: text("token_key_id").notNull(),
    /** IV ‖ GCM tag ‖ ciphertext; the source id is its associated data. */
    tokenCiphertext: bytea("token_ciphertext").notNull(),
    status: text("status").notNull().default("pending"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdBy: uuid("created_by")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "documentation_sources_project_fk",
      columns: [t.projectId, t.organizationId],
      foreignColumns: [projects.id, projects.organizationId],
    }),
    unique("documentation_sources_id_project_organization_key").on(t.id, t.projectId, t.organizationId),
    index("documentation_sources_project_idx").on(t.projectId),
    index("documentation_sources_token_key_idx").on(t.tokenKeyId),
    check("documentation_sources_provider_check", oneOf("provider", DOCUMENTATION_PROVIDERS)),
    check("documentation_sources_status_check", oneOf("status", DOCUMENTATION_SOURCE_STATUSES)),
    check("documentation_sources_token_key_id_check", sql`token_key_id ~ '^[0-9a-f]{16}$'`),
    tenantIsolation(),
  ],
);
