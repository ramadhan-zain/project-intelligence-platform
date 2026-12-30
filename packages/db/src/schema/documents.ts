// Project documents with version history, technical decisions and document links (T-023, FR-2.4, FR-2.5,
// FR-11.4). Allowed values, the source key and what a version holds: OQ-045. RLS: OQ-004.
import {
  DOCUMENT_CATEGORIES,
  DOCUMENT_FORMATS,
  DOCUMENT_ORIGINS,
  DOCUMENT_VISIBILITIES,
} from "@pip/contracts";
import { sql } from "drizzle-orm";
import {
  check,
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
import { oneOf, shareRead, tenantIsolation, timestamps } from "./shared.js";
import { PLATFORM_SOURCE } from "./tasks.js";
import { projects, repositories, repositoryIntegrations, users } from "./tenancy.js";

// Values of the canonical document (docs/fsd/adapter-contract.md); defined in contracts since T-010 (OQ-104).
export { DOCUMENT_FORMATS, DOCUMENT_ORIGINS, DOCUMENT_VISIBILITIES };
export const DECISION_ORIGINS = ["repository", "platform", "agent"] as const;
/** Entities a document links to; names from the envelope's `entity.type` (event-envelope-contract.md). */
export const DOCUMENT_LINK_ENTITY_TYPES = [
  "task",
  "document",
  "requirement",
  "decision",
  "pull_request",
  "commit",
  "release",
] as const;

/** Write through `createDocument` / `updateDocument` (src/documents.ts) so every change gets a version row (FR-11.4). */
export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    repositoryId: uuid("repository_id"),
    /** Integration the document is synchronized through; null unless it comes from a source. */
    integrationId: uuid("integration_id"),
    /** Key of the document source, as on tasks: the integration id, or `platform` (OQ-045). */
    source: text("source")
      .notNull()
      .generatedAlwaysAs(sql.raw(`coalesce(integration_id::text, '${PLATFORM_SOURCE}')`)),
    /** Stable per source path (adapter-contract.md). */
    externalId: text("external_id"),
    title: text("title").notNull(),
    /** Document category (FR-3.12); an unknown source category is `custom` + `metadata.original_type`. */
    type: text("type").notNull().default("custom"),
    format: text("format").notNull().default("markdown"),
    content: text("content").notNull().default(""),
    origin: text("origin").notNull().default("platform"),
    visibility: text("visibility").notNull().default("organization"),
    /** Name and version of what generated the document; set when `origin = generated`. */
    generator: text("generator"),
    sourcePath: text("source_path"),
    sourceBranch: text("source_branch"),
    /** Commit the content was read at (FR-2.14). */
    sourceCommit: text("source_commit"),
    sourceReference: text("source_reference"),
    sourceUrl: text("source_url"),
    sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
    metadata: jsonb("metadata").notNull().default({}),
    /** Creating user; the only reader of a `private` document besides admins (OQ-045). */
    createdBy: uuid("created_by")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    version: integer("version").notNull().default(1),
    /** Deleted on the platform (T-035): hidden from every read; the row and its versions are kept. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by").references(() => users.id),
    /** Who accepted an agent document (`origin = agent`), which stays agent-generated until then (BR-012, OQ-050). */
    acceptedBy: uuid("accepted_by").references(() => users.id),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    /** Its file was no longer found by a full resync (OQ-131); cleared when the file is found again. */
    sourceRemovedAt: timestamp("source_removed_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "documents_project_fk",
      columns: [t.projectId, t.organizationId],
      foreignColumns: [projects.id, projects.organizationId],
    }),
    foreignKey({
      name: "documents_repository_fk",
      columns: [t.repositoryId, t.projectId, t.organizationId],
      foreignColumns: [repositories.id, repositories.projectId, repositories.organizationId],
    }),
    foreignKey({
      name: "documents_integration_fk",
      columns: [t.integrationId, t.projectId, t.organizationId],
      foreignColumns: [
        repositoryIntegrations.id,
        repositoryIntegrations.projectId,
        repositoryIntegrations.organizationId,
      ],
    }),
    unique("documents_id_project_organization_key").on(t.id, t.projectId, t.organizationId),
    unique("documents_project_source_external_key").on(t.projectId, t.source, t.externalId),
    index("documents_project_type_idx").on(t.projectId, t.type),
    check("documents_type_check", oneOf("type", DOCUMENT_CATEGORIES)),
    check("documents_format_check", oneOf("format", DOCUMENT_FORMATS)),
    check("documents_origin_check", oneOf("origin", DOCUMENT_ORIGINS)),
    check("documents_visibility_check", oneOf("visibility", DOCUMENT_VISIBILITIES)),
    // A repository document comes through an integration, from a path; documents the platform holds do not.
    check(
      "documents_origin_source_check",
      sql`case origin
        when 'repository' then integration_id is not null and source_path is not null
        when 'external_service' then true
        else integration_id is null end`,
    ),
    // A synchronized document is identified and traceable at its source (FR-2.14).
    check(
      "documents_source_reference_check",
      sql`integration_id is null or (external_id is not null and source_reference is not null)`,
    ),
    check("documents_generator_check", sql`(origin = 'generated') = (generator is not null)`),
    check("documents_deleted_check", sql`deleted_by is null or deleted_at is not null`),
    check("documents_accepted_check", sql`accepted_at is null or origin = 'agent'`),
    tenantIsolation(),
    // Only documents a manager made `shared`, never one deleted (BR-014, OQ-052).
    shareRead("document_visibility", "visibility = 'shared' and deleted_at is null"),
  ],
);

/**
 * One row per document version: content and title as of that version, the other versioned fields in
 * `snapshot`, the acting user and the source commit; version 1 is the creation (FR-11.4, OQ-045).
 */
export const documentVersions = pgTable(
  "document_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    documentId: uuid("document_id").notNull(),
    version: integer("version").notNull(),
    title: text("title").notNull(),
    content: text("content").notNull(),
    changedFields: text("changed_fields").array().notNull(),
    snapshot: jsonb("snapshot").notNull(),
    /** Commit of a synchronized version; null for a change made on the platform. */
    sourceCommit: text("source_commit"),
    /** Acting user of the tenant context; null for a system job (synchronization, generation). */
    changedBy: uuid("changed_by")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "document_versions_document_fk",
      columns: [t.documentId, t.projectId, t.organizationId],
      foreignColumns: [documents.id, documents.projectId, documents.organizationId],
    }),
    unique("document_versions_document_version_key").on(t.documentId, t.version),
    tenantIsolation(),
  ],
);

export const technicalDecisions = pgTable(
  "technical_decisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    repositoryId: uuid("repository_id"),
    integrationId: uuid("integration_id"),
    source: text("source")
      .notNull()
      .generatedAlwaysAs(sql.raw(`coalesce(integration_id::text, '${PLATFORM_SOURCE}')`)),
    externalId: text("external_id"),
    /** Document the decision is recorded in, if any (e.g. an ADR of type `technical_decision`). */
    documentId: uuid("document_id"),
    title: text("title").notNull(),
    context: text("context").notNull().default(""),
    decision: text("decision").notNull(),
    consequences: text("consequences").notNull().default(""),
    origin: text("origin").notNull().default("platform"),
    /** Platform user who recorded it; for an agent, the user its token belongs to. */
    authorId: uuid("author_id")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    /** Author as named at the source (e.g. an ADR's author line) when they are not a platform user. */
    authorName: text("author_name"),
    sourcePath: text("source_path"),
    sourceCommit: text("source_commit"),
    sourceReference: text("source_reference"),
    sourceUrl: text("source_url"),
    /** Git blob id of the source file the decision was last read from; a sync skips an unchanged file (OQ-129). */
    blobSha: text("blob_sha"),
    /** Its file was no longer found by a full resync: the decision is superseded, never deleted (OQ-122, OQ-131). */
    sourceRemovedAt: timestamp("source_removed_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "technical_decisions_project_fk",
      columns: [t.projectId, t.organizationId],
      foreignColumns: [projects.id, projects.organizationId],
    }),
    foreignKey({
      name: "technical_decisions_repository_fk",
      columns: [t.repositoryId, t.projectId, t.organizationId],
      foreignColumns: [repositories.id, repositories.projectId, repositories.organizationId],
    }),
    foreignKey({
      name: "technical_decisions_integration_fk",
      columns: [t.integrationId, t.projectId, t.organizationId],
      foreignColumns: [
        repositoryIntegrations.id,
        repositoryIntegrations.projectId,
        repositoryIntegrations.organizationId,
      ],
    }),
    foreignKey({
      name: "technical_decisions_document_fk",
      columns: [t.documentId, t.projectId, t.organizationId],
      foreignColumns: [documents.id, documents.projectId, documents.organizationId],
    }),
    unique("technical_decisions_id_project_organization_key").on(t.id, t.projectId, t.organizationId),
    unique("technical_decisions_project_source_external_key").on(t.projectId, t.source, t.externalId),
    index("technical_decisions_project_idx").on(t.projectId),
    check("technical_decisions_origin_check", oneOf("origin", DECISION_ORIGINS)),
    check(
      "technical_decisions_origin_source_check",
      sql`(origin = 'repository') = (integration_id is not null)`,
    ),
    // A synchronized decision is traceable at its source; one made on the platform or by an agent has an author.
    check(
      "technical_decisions_source_reference_check",
      sql`integration_id is null or (external_id is not null and source_reference is not null)`,
    ),
    check("technical_decisions_author_check", sql`origin = 'repository' or author_id is not null`),
    tenantIsolation(),
  ],
);

/** A document related to another entity, e.g. a `specification` to its requirement (OQ-031). */
export const documentLinks = pgTable(
  "document_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id").notNull(),
    documentId: uuid("document_id").notNull(),
    /** Polymorphic target; the service checks it exists in the same project (OQ-045). */
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    createdBy: uuid("created_by")
      .default(sql`app.current_user_id()`)
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "document_links_document_fk",
      columns: [t.documentId, t.projectId, t.organizationId],
      foreignColumns: [documents.id, documents.projectId, documents.organizationId],
    }),
    unique("document_links_document_entity_key").on(t.documentId, t.entityType, t.entityId),
    index("document_links_entity_idx").on(t.entityType, t.entityId),
    check("document_links_entity_type_check", oneOf("entity_type", DOCUMENT_LINK_ENTITY_TYPES)),
    check("document_links_self_check", sql`entity_type <> 'document' or entity_id <> document_id`),
    tenantIsolation(),
  ],
);
