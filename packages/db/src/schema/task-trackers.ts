// Linear and Jira credentials of a project (T-124, FR-13.1; OQ-188): what the sync reads a repository's tasks with
// when its `.project-sync.yaml` says `tasks.source: linear` or `jira`. One row per provider per project. The token is
// encrypted on the row (NFR-7) like a documentation source's (OQ-175) and re-encrypted by the same rotation; the
// Jira site and email are not secret. Not a repository integration: the tasks still hang off the repository's.
// The webhook signing secret (T-128, OQ-189) is the tracker's, pasted by a manager; it is encrypted the same way, on
// its own key id, and verifies the HMAC of a delivery to `/api/webhooks/<provider>/<project id>`.
import { sql } from "drizzle-orm";
import {
  check,
  customType,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { oneOf, tenantIsolation, timestamps } from "./shared.js";
import { projects, users } from "./tenancy.js";

export const TASK_TRACKER_PROVIDERS = ["linear", "jira"] as const;

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export const taskTrackers = pgTable(
  "task_trackers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    provider: text("provider").notNull(),
    /** Jira: the site's base URL, set by a manager, never by a repository file. */
    site: text("site"),
    /** Jira: the account the API token belongs to. */
    email: text("email"),
    /** Id of the key that encrypted the token (OQ-046). */
    tokenKeyId: text("token_key_id").notNull(),
    /** IV ‖ GCM tag ‖ ciphertext; the row id is its associated data. */
    tokenCiphertext: bytea("token_ciphertext").notNull(),
    /** Id of the key that encrypted the webhook signing secret; null while no webhook is set (T-128). */
    webhookSecretKeyId: text("webhook_secret_key_id"),
    /** IV ‖ GCM tag ‖ ciphertext of the signing secret; the row id is in its associated data. */
    webhookSecretCiphertext: bytea("webhook_secret_ciphertext"),
    /** When the signing secret was last set. */
    webhookSecretSetAt: timestamp("webhook_secret_set_at", { withTimezone: true }),
    createdBy: uuid("created_by")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "task_trackers_project_fk",
      columns: [t.projectId, t.organizationId],
      foreignColumns: [projects.id, projects.organizationId],
    }),
    unique("task_trackers_project_provider_key").on(t.projectId, t.provider),
    index("task_trackers_token_key_idx").on(t.tokenKeyId),
    check("task_trackers_provider_check", oneOf("provider", TASK_TRACKER_PROVIDERS)),
    check(
      "task_trackers_jira_site_check",
      sql`(provider = 'jira') = (site is not null and email is not null)`,
    ),
    check("task_trackers_token_key_id_check", sql`token_key_id ~ '^[0-9a-f]{16}$'`),
    index("task_trackers_webhook_secret_key_idx").on(t.webhookSecretKeyId),
    check(
      "task_trackers_webhook_secret_check",
      sql`(webhook_secret_key_id is null) = (webhook_secret_ciphertext is null) and (webhook_secret_key_id is null) = (webhook_secret_set_at is null) and (webhook_secret_key_id is null or webhook_secret_key_id ~ '^[0-9a-f]{16}$')`,
    ),
    tenantIsolation(),
  ],
);
