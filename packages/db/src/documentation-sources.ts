// External documentation sources (T-097, FR-11.7, FR-11.1; OQ-151, OQ-175). A project manager adds one with its
// token, which is encrypted on the row (NFR-7) and only ever leaves as a `Secret`; adding and removing are audited
// (OQ-030), never with the token. The documentation job reads each active source in its organization's tenant
// context and upserts its pages as `external_service` documents: a change writes the next version (FR-11.4).
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import { decryptSecret, encryptSecret, type Keyring, reencryptSecret, type Secret } from "./crypto.js";
import { createDocument, type DocumentPatch, updateDocument } from "./documents.js";
import type { UpsertResult } from "./repository-sync.js";
import { documentationSources } from "./schema/documentation-sources.js";
import { documents } from "./schema/documents.js";
import type { TenantTransaction } from "./tenant.js";
import type { Database } from "./types.js";

export type DocumentationProvider = "notion";
export type DocumentationSourceStatus = "pending" | "active" | "error" | "removed";

/** What a source reads; every id is the provider's. */
export interface DocumentationSourceConfiguration {
  /** Pages read, each with its child pages. */
  pages?: string[];
  /** Databases whose every page is read. */
  databases?: string[];
  /** A category per parent page (or database) id, for pages without a `Category` property (OQ-151). */
  categories?: Record<string, string>;
}

export interface DocumentationSource {
  id: string;
  organizationId: string;
  projectId: string;
  provider: DocumentationProvider;
  name: string;
  configuration: DocumentationSourceConfiguration;
  status: DocumentationSourceStatus;
  lastSyncedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
}

const columns = {
  id: documentationSources.id,
  organizationId: documentationSources.organizationId,
  projectId: documentationSources.projectId,
  provider: documentationSources.provider,
  name: documentationSources.name,
  configuration: documentationSources.configuration,
  status: documentationSources.status,
  lastSyncedAt: documentationSources.lastSyncedAt,
  lastError: documentationSources.lastError,
  createdAt: documentationSources.createdAt,
};
const toSource = (r: Record<string, unknown>) => r as unknown as DocumentationSource;

/** Associated data: a ciphertext only decrypts on the source it was written for (NFR-7). */
const tokenContext = (sourceId: string) => `documentation_source_token:${sourceId}`;

/** Adds a source to a project of the current organization; audited `documentation_source.created`. */
export async function createDocumentationSource(
  tx: TenantTransaction,
  keyring: Keyring,
  input: {
    projectId: string;
    provider: DocumentationProvider;
    name: string;
    configuration: DocumentationSourceConfiguration;
    token: string | Secret;
  },
): Promise<DocumentationSource> {
  const id = crypto.randomUUID();
  const plaintext = typeof input.token === "string" ? input.token : input.token.reveal();
  const { keyId, ciphertext } = encryptSecret(keyring, plaintext, tokenContext(id));
  const [row] = await tx
    .insert(documentationSources)
    .values({
      id,
      organizationId: sql`app.current_org_id()`,
      projectId: input.projectId,
      provider: input.provider,
      name: input.name,
      configuration: input.configuration,
      tokenKeyId: keyId,
      tokenCiphertext: ciphertext,
    })
    .returning(columns);
  if (!row) throw new Error("documentation source insert returned no row");
  await recordAudit(tx, {
    action: "documentation_source.created",
    targetType: "documentation_source",
    targetId: id,
    projectId: input.projectId,
    after: { provider: input.provider, name: input.name, configuration: input.configuration },
  });
  return toSource(row);
}

/** The project's sources, oldest first, without their tokens; removed ones left out. */
export async function listDocumentationSources(
  tx: TenantTransaction,
  projectId: string,
): Promise<DocumentationSource[]> {
  const rows = await tx
    .select(columns)
    .from(documentationSources)
    .where(and(eq(documentationSources.projectId, projectId), ne(documentationSources.status, "removed")))
    .orderBy(asc(documentationSources.createdAt), asc(documentationSources.id));
  return rows.map(toSource);
}

/**
 * Removes a source: it is no longer read, and its documents stay as they were (history); audited
 * `documentation_source.removed` once. False when the project has no such live source.
 */
export async function removeDocumentationSource(
  tx: TenantTransaction,
  projectId: string,
  sourceId: string,
): Promise<boolean> {
  const [row] = await tx
    .update(documentationSources)
    .set({ status: "removed", updatedAt: new Date() })
    .where(
      and(
        eq(documentationSources.id, sourceId),
        eq(documentationSources.projectId, projectId),
        ne(documentationSources.status, "removed"),
      ),
    )
    .returning({ provider: documentationSources.provider, name: documentationSources.name });
  if (!row) return false;
  await recordAudit(tx, {
    action: "documentation_source.removed",
    targetType: "documentation_source",
    targetId: sourceId,
    projectId,
    before: { provider: row.provider, name: row.name },
  });
  return true;
}

/** The sources of the current organization the documentation job reads, with their decrypted tokens. */
export async function sourcesToRead(
  tx: TenantTransaction,
  keyring: Keyring,
): Promise<{ source: DocumentationSource; token: Secret }[]> {
  const rows = await tx
    .select({
      ...columns,
      keyId: documentationSources.tokenKeyId,
      ciphertext: documentationSources.tokenCiphertext,
    })
    .from(documentationSources)
    .where(ne(documentationSources.status, "removed"))
    .orderBy(asc(documentationSources.id));
  return rows.map(({ keyId, ciphertext, ...source }) => ({
    source: toSource(source),
    token: decryptSecret(keyring, { keyId, ciphertext }, tokenContext(source.id)),
  }));
}

/** Records a pass over the source: `active` with the time, or `error` with what went wrong. */
export async function markDocumentationSourceRead(
  tx: TenantTransaction,
  sourceId: string,
  outcome: { at: Date } | { error: string },
): Promise<void> {
  await tx
    .update(documentationSources)
    .set(
      "at" in outcome
        ? { status: "active", lastSyncedAt: outcome.at, lastError: null, updatedAt: new Date() }
        : { status: "error", lastError: outcome.error.slice(0, 1000), updatedAt: new Date() },
    )
    .where(and(eq(documentationSources.id, sourceId), ne(documentationSources.status, "removed")));
}

/** A page as the documentation adapter yields it, in column names. */
export interface ExternalDocument extends Omit<DocumentPatch, "visibility" | "generator"> {
  /** `notion:<page id>`. */
  externalId: string;
  title: string;
  sourceReference: string;
  sourceUrl: string;
  sourceUpdatedAt: Date;
}

/** When the stored page was last changed at its source, by external id, for the project's documents of `sourceId`. */
export async function knownExternalDocuments(
  tx: TenantTransaction,
  projectId: string,
  sourceId: string,
): Promise<Map<string, Date | null>> {
  const rows = await tx
    .select({ externalId: documents.externalId, updatedAt: documents.sourceUpdatedAt })
    .from(documents)
    .where(
      and(
        eq(documents.projectId, projectId),
        eq(documents.origin, "external_service"),
        sql`${documents.metadata}->>'documentation_source_id' = ${sourceId}`,
      ),
    );
  return new Map(rows.map((r) => [r.externalId as string, r.updatedAt]));
}

/**
 * Creates the project's `external_service` document with this external id, or updates it through `updateDocument`
 * so a change writes its version row (FR-11.4). A document deleted on the platform stays deleted.
 */
export async function upsertExternalDocument(
  tx: TenantTransaction,
  source: { projectId: string; sourceId: string },
  document: ExternalDocument,
): Promise<UpsertResult> {
  const metadata = {
    ...(document.metadata as Record<string, unknown> | undefined),
    documentation_source_id: source.sourceId,
  };
  const [current] = await tx
    .select({ id: documents.id, version: documents.version, deletedAt: documents.deletedAt })
    .from(documents)
    .where(
      and(
        eq(documents.projectId, source.projectId),
        eq(documents.origin, "external_service"),
        eq(documents.externalId, document.externalId),
      ),
    );
  if (!current) {
    await createDocument(tx, {
      ...document,
      metadata,
      organizationId: sql`app.current_org_id()` as unknown as string,
      projectId: source.projectId,
      origin: "external_service",
    });
    return "created";
  }
  if (current.deletedAt) return "unchanged";
  const { externalId: _, ...patch } = document;
  const updated = await updateDocument(tx, current.id, { ...patch, metadata });
  return updated && updated.version !== current.version ? "updated" : "unchanged";
}

/**
 * Re-encrypts every source token not on the current key (`make db-rotate-secrets`, as the owner role); returns how
 * many changed. A row changed meanwhile is left for the next run.
 */
export async function rotateDocumentationSourceTokens(
  db: Database,
  keyring: Keyring,
  batchSize = 100,
): Promise<number> {
  let rotated = 0;
  for (;;) {
    const rows = await db
      .select({
        id: documentationSources.id,
        keyId: documentationSources.tokenKeyId,
        ciphertext: documentationSources.tokenCiphertext,
      })
      .from(documentationSources)
      .where(ne(documentationSources.tokenKeyId, keyring.currentKeyId))
      .orderBy(asc(documentationSources.id))
      .limit(batchSize);
    if (rows.length === 0) return rotated;
    for (const row of rows) {
      const next = reencryptSecret(keyring, row, tokenContext(row.id));
      const updated = await db
        .update(documentationSources)
        .set({ tokenKeyId: next.keyId, tokenCiphertext: next.ciphertext, updatedAt: new Date() })
        .where(and(eq(documentationSources.id, row.id), eq(documentationSources.tokenKeyId, row.keyId)))
        .returning({ id: documentationSources.id });
      rotated += updated.length;
    }
  }
}
