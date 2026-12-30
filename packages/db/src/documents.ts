import { isDeepStrictEqual } from "node:util";
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import { VersionConflictError } from "./organizations.js";
import { documentLinks, documents, documentVersions } from "./schema/documents.js";
import { repositories, users } from "./schema/tenancy.js";
import { type TenantTransaction, withUser } from "./tenant.js";
import type { Database } from "./types.js";

export type Document = typeof documents.$inferSelect;
export type NewDocument = Omit<typeof documents.$inferInsert, "version" | "createdAt" | "updatedAt">;
export type DocumentVersion = typeof documentVersions.$inferSelect;

/** Fields an update may change; identity (project, repository, integration, external id, origin) is fixed at creation. */
const VERSIONED_FIELDS = [
  "title",
  "type",
  "format",
  "content",
  "visibility",
  "generator",
  "sourcePath",
  "sourceBranch",
  "sourceCommit",
  "sourceReference",
  "sourceUrl",
  "sourceUpdatedAt",
  "metadata",
] as const satisfies readonly (keyof Document)[];
type VersionedField = (typeof VERSIONED_FIELDS)[number];
export type DocumentPatch = Partial<Pick<Document, VersionedField>>;

/** What `document.read` needs of a document of the current organization; null when there is none. */
export async function getDocumentAccess(
  tx: TenantTransaction,
  documentId: string,
): Promise<{ projectId: string; visibility: string; createdBy: string | null } | null> {
  const [row] = await tx
    .select({
      projectId: documents.projectId,
      visibility: documents.visibility,
      createdBy: documents.createdBy,
    })
    .from(documents)
    .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)));
  return row ?? null;
}

/** Inserts a document and its version 1. */
export async function createDocument(tx: TenantTransaction, values: NewDocument): Promise<Document> {
  const [document] = await tx
    .insert(documents)
    .values({ ...values, version: 1 })
    .returning();
  if (!document) throw new Error("document insert returned no row");
  await writeVersion(
    tx,
    document,
    VERSIONED_FIELDS.filter((f) => !isEmpty(document[f])),
  );
  return document;
}

/**
 * Applies `patch` and writes the next `document_versions` row in the same transaction (FR-11.4). The row
 * lock serializes concurrent updates. A patch that changes nothing writes nothing. Returns null when the
 * document does not exist (or is deleted) in the current organization; `expectedVersion` other than the current
 * one throws `VersionConflictError`.
 */
export async function updateDocument(
  tx: TenantTransaction,
  documentId: string,
  patch: DocumentPatch,
  options: { expectedVersion?: number } = {},
): Promise<Document | null> {
  const [current] = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
    .for("update");
  if (!current) return null;
  if (options.expectedVersion !== undefined && options.expectedVersion !== current.version) {
    throw new VersionConflictError(current);
  }

  const changed = VERSIONED_FIELDS.filter(
    (f) => patch[f] !== undefined && !isDeepStrictEqual(patch[f], current[f]),
  );
  if (changed.length === 0) return current;

  const changes = Object.fromEntries(changed.map((f) => [f, patch[f]])) as DocumentPatch;
  const [updated] = await tx
    .update(documents)
    .set({ ...changes, version: current.version + 1 })
    .where(eq(documents.id, documentId))
    .returning();
  if (!updated) throw new Error("document update returned no row");
  await writeVersion(tx, updated, changed);
  return updated;
}

async function writeVersion(
  tx: TenantTransaction,
  document: Document,
  changedFields: VersionedField[],
): Promise<void> {
  await tx.insert(documentVersions).values({
    organizationId: document.organizationId,
    projectId: document.projectId,
    documentId: document.id,
    version: document.version,
    title: document.title,
    content: document.content,
    changedFields,
    snapshot: Object.fromEntries(
      VERSIONED_FIELDS.filter((f) => f !== "title" && f !== "content").map((f) => [f, document[f]]),
    ),
    sourceCommit: document.sourceCommit,
  });
}

function isEmpty(value: unknown): boolean {
  return (
    value === null || value === "" || (typeof value === "object" && Object.keys(value as object).length === 0)
  );
}

// ---------------------------------------------------------------------------------------------------------
// Reads and platform writes of the document API (T-035)

/** The organization and project of a document, for a user who is an active member of its organization. */
export async function findDocumentScope(
  db: Database,
  userId: string,
  documentId: string,
): Promise<{ orgId: string; projectId: string } | null> {
  const rows = await withUser(db, userId, (tx) =>
    tx.execute(sql`select organization_id, project_id from app.find_document_scope(${documentId})`),
  );
  const row = rows[0] as { organization_id: string; project_id: string } | undefined;
  return row ? { orgId: row.organization_id, projectId: row.project_id } : null;
}

/** Which documents a reader sees: the visibilities they may read, and `private` ones of `privateOf` (OQ-045). */
export interface DocumentReach {
  visibilities: string[];
  privateOf: string | null;
}

export interface DocumentView {
  document: Document;
  repository: { id: string; name: string } | null;
  createdBy: { id: string; name: string } | null;
  /** Who made the latest version; null for a synchronization. */
  updatedBy: { id: string; name: string } | null;
}

export interface DocumentFilter {
  q?: string;
  types?: string[];
  origins?: string[];
  repositoryIds?: string[];
  /** Include documents no repository holds. */
  platform?: boolean;
  sort?: { field: "updated_at" | "title"; direction: "asc" | "desc" };
  offset?: number;
  limit?: number;
}

function reachCondition(reach: DocumentReach): SQL {
  const parts: SQL[] = [];
  if (reach.visibilities.length > 0) parts.push(inArray(documents.visibility, reach.visibilities));
  if (reach.privateOf) {
    parts.push(and(eq(documents.visibility, "private"), eq(documents.createdBy, reach.privateOf)) as SQL);
  }
  return parts.length > 0 ? (or(...parts) as SQL) : sql`false`;
}

const creator = sql<string | null>`(select u.name from users u where u.id = "documents"."created_by")`;
const latestEditor = sql<{ id: string; name: string } | null>`(
  select json_build_object('id', u.id, 'name', u.name) from document_versions v
  join users u on u.id = v.changed_by
  where v.document_id = "documents"."id" and v.version = "documents"."version")`;

const viewColumns = {
  document: documents,
  repositoryName: repositories.externalId,
  creatorName: creator,
  updatedBy: latestEditor,
};

function toView(row: {
  document: Document;
  repositoryName: string | null;
  creatorName: string | null;
  updatedBy: { id: string; name: string } | null;
}): DocumentView {
  const d = row.document;
  return {
    document: d,
    // A repository is shown by the part of `owner/name` after `/` (OQ-076).
    repository:
      d.repositoryId && row.repositoryName
        ? { id: d.repositoryId, name: row.repositoryName.slice(row.repositoryName.lastIndexOf("/") + 1) }
        : null,
    createdBy: d.createdBy && row.creatorName ? { id: d.createdBy, name: row.creatorName } : null,
    updatedBy: row.updatedBy,
  };
}

/** The project's documents within `reach`, filtered, sorted and paged, with the total. Deleted ones never. */
export async function listDocuments(
  tx: TenantTransaction,
  projectId: string,
  reach: DocumentReach,
  filter: DocumentFilter = {},
): Promise<{ items: DocumentView[]; total: number }> {
  const conditions: (SQL | undefined)[] = [
    eq(documents.projectId, projectId),
    isNull(documents.deletedAt),
    reachCondition(reach),
  ];
  if (filter.q) conditions.push(ilike(documents.title, `%${filter.q.replace(/[\\%_]/g, "\\$&")}%`));
  if (filter.types?.length) conditions.push(inArray(documents.type, filter.types));
  if (filter.origins?.length) conditions.push(inArray(documents.origin, filter.origins));
  if (filter.repositoryIds || filter.platform) {
    const sources: SQL[] = [];
    if (filter.repositoryIds?.length) sources.push(inArray(documents.repositoryId, filter.repositoryIds));
    if (filter.platform) sources.push(isNull(documents.repositoryId));
    conditions.push(sources.length > 0 ? (or(...sources) as SQL) : sql`false`);
  }
  const where = and(...conditions);
  const sort = filter.sort ?? { field: "updated_at", direction: "desc" };
  const column = sort.field === "title" ? documents.title : documents.updatedAt;
  const rows = await tx
    .select(viewColumns)
    .from(documents)
    .leftJoin(repositories, eq(repositories.id, documents.repositoryId))
    .where(where)
    .orderBy(sort.direction === "asc" ? asc(column) : desc(column), asc(documents.id))
    .offset(filter.offset ?? 0)
    .limit(filter.limit ?? 50);
  const [counted] = await tx.select({ total: count() }).from(documents).where(where);
  return { items: rows.map(toView), total: counted?.total ?? 0 };
}

/** One document that is not deleted, with names for its repository, creator and last editor. */
export async function getDocumentView(
  tx: TenantTransaction,
  documentId: string,
): Promise<DocumentView | null> {
  const [row] = await tx
    .select(viewColumns)
    .from(documents)
    .leftJoin(repositories, eq(repositories.id, documents.repositoryId))
    .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)));
  return row ? toView(row) : null;
}

export async function listDocumentLinks(
  tx: TenantTransaction,
  documentId: string,
): Promise<{ entityType: string; entityId: string }[]> {
  return tx
    .select({ entityType: documentLinks.entityType, entityId: documentLinks.entityId })
    .from(documentLinks)
    .where(eq(documentLinks.documentId, documentId))
    .orderBy(asc(documentLinks.createdAt));
}

/** A document linked to an entity, as the entity shows it. */
export interface LinkedDocument {
  id: string;
  title: string;
  type: string;
  visibility: string;
  linkedAt: Date;
}

/** The documents within `reach` linked to the entity, of `types` when given, oldest link first; deleted ones never. */
export async function listLinkedDocuments(
  tx: TenantTransaction,
  entity: { type: string; id: string },
  reach: DocumentReach,
  types?: string[],
): Promise<LinkedDocument[]> {
  const conditions: (SQL | undefined)[] = [
    eq(documentLinks.entityType, entity.type),
    eq(documentLinks.entityId, entity.id),
    isNull(documents.deletedAt),
    reachCondition(reach),
  ];
  if (types?.length) conditions.push(inArray(documents.type, types));
  return tx
    .select({
      id: documents.id,
      title: documents.title,
      type: documents.type,
      visibility: documents.visibility,
      linkedAt: documentLinks.createdAt,
    })
    .from(documentLinks)
    .innerJoin(documents, eq(documents.id, documentLinks.documentId))
    .where(and(...conditions))
    .orderBy(asc(documentLinks.createdAt), asc(documents.id));
}

/**
 * Links a document to an entity of its own project; the caller checks the entity is in that project (OQ-045).
 * Linking twice changes nothing.
 */
export async function linkDocument(
  tx: TenantTransaction,
  document: Pick<Document, "id" | "projectId" | "organizationId">,
  entity: { type: string; id: string },
): Promise<{ created: boolean }> {
  const inserted = await tx
    .insert(documentLinks)
    .values({
      organizationId: document.organizationId,
      projectId: document.projectId,
      documentId: document.id,
      entityType: entity.type,
      entityId: entity.id,
    })
    .onConflictDoNothing()
    .returning({ id: documentLinks.id });
  return { created: inserted.length > 0 };
}

/** Removes the link; false when there was none. */
export async function unlinkDocument(
  tx: TenantTransaction,
  documentId: string,
  entity: { type: string; id: string },
): Promise<boolean> {
  const deleted = await tx
    .delete(documentLinks)
    .where(
      and(
        eq(documentLinks.documentId, documentId),
        eq(documentLinks.entityType, entity.type),
        eq(documentLinks.entityId, entity.id),
      ),
    )
    .returning({ id: documentLinks.id });
  return deleted.length > 0;
}

export interface DocumentVersionEntry {
  version: number;
  title: string;
  content: string;
  changedFields: string[];
  sourceCommit: string | null;
  changedBy: { id: string; name: string } | null;
  createdAt: Date;
}

const versionColumns = {
  version: documentVersions.version,
  title: documentVersions.title,
  content: documentVersions.content,
  changedFields: documentVersions.changedFields,
  sourceCommit: documentVersions.sourceCommit,
  changedById: documentVersions.changedBy,
  changedByName: users.name,
  createdAt: documentVersions.createdAt,
};

function toVersionEntry(r: {
  version: number;
  title: string;
  content: string;
  changedFields: string[];
  sourceCommit: string | null;
  changedById: string | null;
  changedByName: string | null;
  createdAt: Date;
}): DocumentVersionEntry {
  const { changedById, changedByName, ...rest } = r;
  return { ...rest, changedBy: changedById ? { id: changedById, name: changedByName ?? "" } : null };
}

/** The document's versions, newest first. */
export async function listDocumentVersions(
  tx: TenantTransaction,
  documentId: string,
  page: { offset?: number; limit?: number } = {},
): Promise<{ items: DocumentVersionEntry[]; total: number }> {
  const rows = await tx
    .select(versionColumns)
    .from(documentVersions)
    .leftJoin(users, eq(users.id, documentVersions.changedBy))
    .where(eq(documentVersions.documentId, documentId))
    .orderBy(desc(documentVersions.version))
    .offset(page.offset ?? 0)
    .limit(page.limit ?? 50);
  const [counted] = await tx
    .select({ total: count() })
    .from(documentVersions)
    .where(eq(documentVersions.documentId, documentId));
  return { items: rows.map(toVersionEntry), total: counted?.total ?? 0 };
}

export async function getDocumentVersion(
  tx: TenantTransaction,
  documentId: string,
  version: number,
): Promise<DocumentVersionEntry | null> {
  const [row] = await tx
    .select(versionColumns)
    .from(documentVersions)
    .leftJoin(users, eq(users.id, documentVersions.changedBy))
    .where(and(eq(documentVersions.documentId, documentId), eq(documentVersions.version, version)));
  return row ? toVersionEntry(row) : null;
}

/**
 * Restores `version`'s title and content as the next version (FR-11.5); history is never rewritten, and
 * visibility stays as it is now. Audited as `document.restored`. Null when the document or version does not
 * exist; a version equal to the current content writes nothing and is not audited.
 */
export async function restoreDocumentVersion(
  tx: TenantTransaction,
  documentId: string,
  version: number,
): Promise<Document | null> {
  const target = await getDocumentVersion(tx, documentId, version);
  if (!target) return null;
  const [current] = await tx
    .select({ version: documents.version })
    .from(documents)
    .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)));
  if (!current) return null;
  const restored = await updateDocument(tx, documentId, { title: target.title, content: target.content });
  if (restored && restored.version !== current.version) {
    await recordAudit(tx, {
      action: "document.restored",
      targetType: "document",
      targetId: documentId,
      projectId: restored.projectId,
      before: { version: current.version },
      after: { version: restored.version, restored_from: version },
    });
  }
  return restored;
}

/** Marks the document deleted (its versions are kept) and audits `document.deleted`; false when there is none. */
export async function deleteDocument(tx: TenantTransaction, documentId: string): Promise<boolean> {
  const [deleted] = await tx
    .update(documents)
    .set({ deletedAt: new Date(), deletedBy: sql`app.current_user_id()` })
    .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
    .returning({ projectId: documents.projectId, title: documents.title, version: documents.version });
  if (!deleted) return false;
  await recordAudit(tx, {
    action: "document.deleted",
    targetType: "document",
    targetId: documentId,
    projectId: deleted.projectId,
    before: { title: deleted.title, version: deleted.version },
  });
  return true;
}

/**
 * A person accepts an agent document (`origin = agent`, BR-012, OQ-050). Null when the organization has no such
 * live document; the document unchanged when it is not an agent's or already accepted.
 */
export async function acceptAgentDocument(
  tx: TenantTransaction,
  documentId: string,
  userId: string,
): Promise<{ document: Document; accepted: boolean } | null> {
  const [accepted] = await tx
    .update(documents)
    .set({ acceptedBy: userId, acceptedAt: new Date() })
    .where(
      and(
        eq(documents.id, documentId),
        eq(documents.origin, "agent"),
        isNull(documents.acceptedAt),
        isNull(documents.deletedAt),
      ),
    )
    .returning();
  if (accepted) return { document: accepted, accepted: true };
  const [document] = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)));
  return document ? { document, accepted: false } : null;
}
