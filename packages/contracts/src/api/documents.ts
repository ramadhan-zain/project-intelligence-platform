// Documents, versions, diff and restore (T-035, FR-11.1, FR-11.2, FR-11.4, FR-11.5; R-22 – R-24, S-10). Reading
// needs `document.read` with the document's own visibility (`private` = creator only). Native documents
// (`origin = platform`) are written with `document.write`; restore and delete also need the caller to be the
// document's creator or a project manager. Any other origin is owned by its source: writes answer `422
// source_owned`, and `editable_fields` is empty.
import { z } from "zod";
import { DocumentCategory, DocumentFormat, DocumentOrigin, DocumentVisibility } from "../enums.js";
import { ListQuery, listOf, repeated, sortBy } from "./list.js";
import { defineRoute } from "./route.js";
import { AgentMark } from "./tasks.js";

const ProjectParams = z.object({ projectId: z.uuid() });
const DocumentParams = z.object({ documentId: z.uuid() });
const VersionParams = DocumentParams.extend({ version: z.coerce.number().int().min(1) });

/** Fields `PATCH /api/documents/:documentId` takes; `editable_fields` is a subset of these. */
export const DOCUMENT_EDITABLE_FIELDS = ["title", "type", "content", "visibility"] as const;
export type DocumentEditableField = (typeof DOCUMENT_EDITABLE_FIELDS)[number];

const DocumentTitle = z.string().trim().min(1).max(500);
/** Markdown up to 1 MB. */
const DocumentContent = z.string().max(1_000_000);
const Person = z.object({ id: z.uuid(), name: z.string() });

export const Document = z.object({
  id: z.uuid(),
  project_id: z.uuid(),
  title: z.string(),
  /** Category (FR-3.12). */
  type: DocumentCategory,
  format: DocumentFormat,
  origin: DocumentOrigin,
  /** What generated a `generated` document (BR-013). */
  generator: z.string().nullable(),
  visibility: DocumentVisibility,
  repository: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  source_path: z.string().nullable(),
  source_url: z.string().nullable(),
  created_by: Person.nullable(),
  /** Who made the latest version; null for a synchronization. */
  updated_by: Person.nullable(),
  /** Fields the caller may change: native documents only, with `document.write` (FR-8.3). */
  editable_fields: z.array(z.enum(DOCUMENT_EDITABLE_FIELDS)),
  /** The caller may restore versions of and delete this document. */
  can_restore: z.boolean(),
  /** An agent document (`origin = agent`): agent-generated until a person accepts it (BR-012, OQ-050). */
  agent: AgentMark.nullable(),
  version: z.number().int().positive(),
  created_at: z.iso.datetime({ offset: true }),
  updated_at: z.iso.datetime({ offset: true }),
});
export type Document = z.infer<typeof Document>;

export const DocumentDetail = Document.extend({
  content: z.string(),
  source_branch: z.string().nullable(),
  source_commit: z.string().nullable(),
  source_reference: z.string().nullable(),
  /** Entities the document is linked to (OQ-031). */
  links: z.array(z.object({ entity_type: z.string(), entity_id: z.uuid() })),
});
export type DocumentDetail = z.infer<typeof DocumentDetail>;

export const DOCUMENT_SORT_FIELDS = ["updated_at", "title"] as const;

export const ListDocumentsQuery = ListQuery.extend({
  /** Matches the title, case-insensitive. */
  q: z.string().trim().min(1).max(200).optional(),
  type: repeated(DocumentCategory).optional(),
  origin: repeated(DocumentOrigin).optional(),
  /** A repository id, or `platform` for documents no repository holds. */
  repository: repeated(z.union([z.literal("platform"), z.uuid()])).optional(),
  sort: sortBy(DOCUMENT_SORT_FIELDS).default("-updated_at"),
});
export type ListDocumentsQuery = z.infer<typeof ListDocumentsQuery>;

/** A native Markdown document (FR-11.2). */
export const CreateDocumentBody = z.object({
  title: DocumentTitle,
  type: DocumentCategory.default("custom"),
  content: DocumentContent.default(""),
  visibility: DocumentVisibility.default("project"),
});
export type CreateDocumentBody = z.infer<typeof CreateDocumentBody>;

/** Send with `If-Match: <version>`. Only native documents change (FR-8.3). */
export const UpdateDocumentBody = z
  .object({
    title: DocumentTitle.optional(),
    type: DocumentCategory.optional(),
    content: DocumentContent.optional(),
    visibility: DocumentVisibility.optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Give at least one field" });
export type UpdateDocumentBody = z.infer<typeof UpdateDocumentBody>;

/** One version of a document (FR-11.4); version 1 is the creation. */
export const DocumentVersion = z.object({
  version: z.number().int().positive(),
  title: z.string(),
  changed_fields: z.array(z.string()),
  /** Commit of a synchronized version. */
  source_commit: z.string().nullable(),
  /** The user who made the version; `system` for a synchronization. */
  actor: z.object({ type: z.enum(["user", "system"]), id: z.uuid().nullable(), name: z.string().nullable() }),
  created_at: z.iso.datetime({ offset: true }),
});
export type DocumentVersion = z.infer<typeof DocumentVersion>;

export const DocumentVersionDetail = DocumentVersion.extend({ content: z.string() });
export type DocumentVersionDetail = z.infer<typeof DocumentVersionDetail>;

export const DiffDocumentQuery = z.object({
  from: z.coerce.number().int().min(1),
  to: z.coerce.number().int().min(1),
});

/** One line of a line-mode diff. */
export const DiffLine = z.object({ op: z.enum(["equal", "insert", "delete"]), text: z.string() });

/** Two versions side by side, and a line diff unless the documents are too large to compare (`lines: null`). */
export const DocumentDiff = z.object({
  from: DocumentVersionDetail,
  to: DocumentVersionDetail,
  lines: z.array(DiffLine).nullable(),
});
export type DocumentDiff = z.infer<typeof DocumentDiff>;

export const listDocumentsRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/documents",
  operationId: "listDocuments",
  summary: "The project's documents the caller may read, filtered and sorted (R-22)",
  tag: "documents",
  auth: "member",
  params: ProjectParams,
  query: ListDocumentsQuery,
  responses: { 200: listOf(Document) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const createDocumentRoute = defineRoute({
  method: "POST",
  path: "/api/projects/:projectId/documents",
  operationId: "createDocument",
  summary: "Create a native Markdown document (document.write; FR-11.2)",
  tag: "documents",
  auth: "member",
  params: ProjectParams,
  body: CreateDocumentBody,
  responses: { 201: DocumentDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const getDocumentRoute = defineRoute({
  method: "GET",
  path: "/api/documents/:documentId",
  operationId: "getDocument",
  summary: "One document with its content (document.read with its visibility; R-23)",
  tag: "documents",
  auth: "member",
  params: DocumentParams,
  responses: { 200: DocumentDetail },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const updateDocumentRoute = defineRoute({
  method: "PATCH",
  path: "/api/documents/:documentId",
  operationId: "updateDocument",
  summary: "Edit a native document; needs If-Match; a synchronized one answers source_owned (document.write)",
  tag: "documents",
  auth: "member",
  params: DocumentParams,
  body: UpdateDocumentBody,
  responses: { 200: DocumentDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "version_conflict", "source_owned"],
});

export const deleteDocumentRoute = defineRoute({
  method: "DELETE",
  path: "/api/documents/:documentId",
  operationId: "deleteDocument",
  summary: "Delete a native document; its history is kept and the deletion audited (creator or manager)",
  tag: "documents",
  auth: "member",
  params: DocumentParams,
  responses: { 204: z.null() },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "source_owned"],
});

export const listDocumentVersionsRoute = defineRoute({
  method: "GET",
  path: "/api/documents/:documentId/versions",
  operationId: "listDocumentVersions",
  summary: "The document's versions, newest first (FR-11.4; R-24)",
  tag: "documents",
  auth: "member",
  params: DocumentParams,
  query: ListQuery,
  responses: { 200: listOf(DocumentVersion) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const getDocumentVersionRoute = defineRoute({
  method: "GET",
  path: "/api/documents/:documentId/versions/:version",
  operationId: "getDocumentVersion",
  summary: "One version of the document with its content",
  tag: "documents",
  auth: "member",
  params: VersionParams,
  responses: { 200: DocumentVersionDetail },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const diffDocumentRoute = defineRoute({
  method: "GET",
  path: "/api/documents/:documentId/diff",
  operationId: "diffDocument",
  summary: "Compare two versions of the document, line by line (FR-11.5)",
  tag: "documents",
  auth: "member",
  params: DocumentParams,
  query: DiffDocumentQuery,
  responses: { 200: DocumentDiff },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const restoreDocumentVersionRoute = defineRoute({
  method: "POST",
  path: "/api/documents/:documentId/versions/:version/restore",
  operationId: "restoreDocumentVersion",
  summary: "Restore a version of a native document as a new version; history is never rewritten (FR-11.5)",
  tag: "documents",
  auth: "member",
  params: VersionParams,
  responses: { 200: DocumentDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "source_owned"],
});

export const acceptDocumentRoute = defineRoute({
  method: "POST",
  path: "/api/documents/:documentId/accept",
  operationId: "acceptDocument",
  summary:
    "Accept an agent document: no longer agent-generated; audited (document.write; R-17, BR-012, OQ-050)",
  tag: "documents",
  auth: "member",
  params: DocumentParams,
  responses: { 200: DocumentDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const DOCUMENT_ROUTES = [
  listDocumentsRoute,
  createDocumentRoute,
  getDocumentRoute,
  acceptDocumentRoute,
  updateDocumentRoute,
  deleteDocumentRoute,
  listDocumentVersionsRoute,
  getDocumentVersionRoute,
  diffDocumentRoute,
  restoreDocumentVersionRoute,
] as const;
