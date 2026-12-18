import { isDeepStrictEqual } from "node:util";
import { eq } from "drizzle-orm";
import { documents, documentVersions } from "./schema/documents.js";
import type { TenantTransaction } from "./tenant.js";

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
    .where(eq(documents.id, documentId));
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
 * document does not exist in the current organization.
 */
export async function updateDocument(
  tx: TenantTransaction,
  documentId: string,
  patch: DocumentPatch,
): Promise<Document | null> {
  const [current] = await tx.select().from(documents).where(eq(documents.id, documentId)).for("update");
  if (!current) return null;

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
