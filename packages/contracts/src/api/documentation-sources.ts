// External documentation sources of a project (T-097, FR-11.7, FR-11.1; OQ-151, OQ-175): Notion pages and databases
// read with the source's own integration token, which is written once and never answered back. Owners, admins and
// the project's managers list, add and remove them; adding and removing are audited.
import { z } from "zod";
import { defineRoute } from "./route.js";

const ProjectParams = z.object({ projectId: z.uuid() });
const SourceParams = z.object({ projectId: z.uuid(), sourceId: z.uuid() });

/** A Notion page or database id: 32 hex digits, with or without dashes. */
const NotionId = z
  .string()
  .trim()
  .regex(
    /^[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}$/,
    "Expected a Notion id",
  );

export const DocumentationSourceConfiguration = z.object({
  /** Pages read, each with its child pages. */
  pages: z.array(NotionId).max(100).default([]),
  /** Databases whose every page is read. */
  databases: z.array(NotionId).max(100).default([]),
  /** A document category per parent page or database id, for pages without a `Category` select (OQ-151). */
  categories: z.record(NotionId, z.string().trim().min(1).max(100)).default({}),
});
export type DocumentationSourceConfiguration = z.infer<typeof DocumentationSourceConfiguration>;

export const DocumentationSource = z.object({
  id: z.uuid(),
  project_id: z.uuid(),
  provider: z.enum(["notion"]),
  name: z.string(),
  configuration: DocumentationSourceConfiguration,
  /** `pending` until first read; `error` with `last_error` when the last pass failed. */
  status: z.enum(["pending", "active", "error"]),
  last_synced_at: z.iso.datetime({ offset: true }).nullable(),
  last_error: z.string().nullable(),
  created_at: z.iso.datetime({ offset: true }),
});
export type DocumentationSource = z.infer<typeof DocumentationSource>;

export const CreateDocumentationSourceBody = DocumentationSourceConfiguration.extend({
  provider: z.literal("notion"),
  name: z.string().trim().min(1).max(100),
  /** The Notion internal integration token the pages are shared with; stored encrypted, never answered. */
  token: z.string().trim().min(1).max(500),
}).refine((b) => b.pages.length + b.databases.length > 0, {
  message: "Name at least one page or database",
  path: ["pages"],
});
export type CreateDocumentationSourceBody = z.infer<typeof CreateDocumentationSourceBody>;

export const listDocumentationSourcesRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/documentation-sources",
  operationId: "listDocumentationSources",
  summary: "The project's external documentation sources, without their tokens (manager)",
  tag: "documents",
  auth: "member",
  params: ProjectParams,
  responses: { 200: z.object({ items: z.array(DocumentationSource) }) },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const createDocumentationSourceRoute = defineRoute({
  method: "POST",
  path: "/api/projects/:projectId/documentation-sources",
  operationId: "createDocumentationSource",
  summary: "Add a Notion source: its pages become documents within 15 minutes; audited (FR-11.7)",
  tag: "documents",
  auth: "member",
  params: ProjectParams,
  body: CreateDocumentationSourceBody,
  responses: { 201: DocumentationSource },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "unavailable"],
});

export const removeDocumentationSourceRoute = defineRoute({
  method: "DELETE",
  path: "/api/projects/:projectId/documentation-sources/:sourceId",
  operationId: "removeDocumentationSource",
  summary: "Remove a source: it is no longer read, its documents stay; audited",
  tag: "documents",
  auth: "member",
  params: SourceParams,
  responses: { 204: z.null() },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const DOCUMENTATION_SOURCE_ROUTES = [
  listDocumentationSourcesRoute,
  createDocumentationSourceRoute,
  removeDocumentationSourceRoute,
] as const;
