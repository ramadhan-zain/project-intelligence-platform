// Integration secrets (encrypted) and integration / API tokens (hashed) (T-027, NFR-7, NFR-8, AC-29).
// Formats: OQ-021, OQ-046. RLS: OQ-004; tokens are looked up before a tenant context only through the
// SECURITY DEFINER functions of migrations/0005_credentials.sql.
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
import { tenantIsolation, timestamps } from "./shared.js";
import { organizationMembers, repositoryIntegrations } from "./tenancy.js";

export const API_TOKEN_SCOPES = ["read", "write"] as const;

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** One encrypted credential of one integration (NFR-7); read and written through src/credentials.ts. */
export const integrationSecrets = pgTable(
  "integration_secrets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    integrationId: uuid("integration_id").notNull(),
    /** e.g. `webhook_secret`, `access_token`. */
    name: text("name").notNull(),
    /** Id of the key that encrypted it (OQ-046). */
    keyId: text("key_id").notNull(),
    /** IV ‖ GCM tag ‖ ciphertext; the integration id and name are its associated data. */
    ciphertext: bytea("ciphertext").notNull(),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "integration_secrets_integration_fk",
      columns: [t.integrationId, t.projectId, t.organizationId],
      foreignColumns: [
        repositoryIntegrations.id,
        repositoryIntegrations.projectId,
        repositoryIntegrations.organizationId,
      ],
    }),
    unique("integration_secrets_integration_name_key").on(t.integrationId, t.name),
    index("integration_secrets_key_id_idx").on(t.keyId),
    check("integration_secrets_name_check", sql`name ~ '^[a-z][a-z0-9_]{0,62}$'`),
    check("integration_secrets_key_id_check", sql`key_id ~ '^[0-9a-f]{16}$'`),
    check("integration_secrets_ciphertext_check", sql`octet_length(ciphertext) >= 28`),
    tenantIsolation(),
  ],
);

/** Token a push adapter posts events with; scoped to one integration (OQ-021, NFR-7). */
export const integrationTokens = pgTable(
  "integration_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    integrationId: uuid("integration_id").notNull(),
    /** SHA-256 hex of the token; the token itself is never stored. */
    tokenHash: text("token_hash").notNull().unique(),
    /** Prefix and last 4 characters, for lists. */
    hint: text("hint").notNull(),
    /** No foreign key: the token outlives its creator's account. */
    createdBy: uuid("created_by").default(sql`app.current_user_id()`),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "integration_tokens_integration_fk",
      columns: [t.integrationId, t.projectId, t.organizationId],
      foreignColumns: [
        repositoryIntegrations.id,
        repositoryIntegrations.projectId,
        repositoryIntegrations.organizationId,
      ],
    }),
    index("integration_tokens_integration_idx").on(t.integrationId),
    check("integration_tokens_token_hash_check", sql`token_hash ~ '^[0-9a-f]{64}$'`),
    tenantIsolation(),
  ],
);

/** Personal access token of one user in one organization, used by agents for REST and MCP (OQ-020). */
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    userId: uuid("user_id").notNull(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    hint: text("hint").notNull(),
    scopes: text("scopes").array().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Scoped to a user-organization pair that exists as a membership.
    foreignKey({
      name: "api_tokens_member_fk",
      columns: [t.organizationId, t.userId],
      foreignColumns: [organizationMembers.organizationId, organizationMembers.userId],
    }),
    index("api_tokens_organization_user_idx").on(t.organizationId, t.userId),
    check("api_tokens_token_hash_check", sql`token_hash ~ '^[0-9a-f]{64}$'`),
    check("api_tokens_name_check", sql`char_length(name) between 1 and 100`),
    check(
      "api_tokens_scopes_check",
      sql`cardinality(scopes) >= 1 and scopes <@ array[${sql.raw(API_TOKEN_SCOPES.map((s) => `'${s}'`).join(", "))}]::text[]`,
    ),
    tenantIsolation(),
  ],
);
