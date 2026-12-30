// Project shares and the client portal (T-082, FR-10.3, FR-10.4, FR-6.5, BR-014, BR-015, AC-23, AC-27, AC-28;
// OQ-052, OQ-166 – OQ-169). Owners, admins and the project's managers share a project with another organization,
// change its permissions and revoke it (`project.manage`), each audited. Members of the shared-with organization
// read the shared project through the portal routes only; every portal request reads the share again, so a
// revoked share answers `404` on the next request. A project or share the caller may not see is `404`.
import { z } from "zod";
import { DocumentCategory, DocumentFormat } from "../enums.js";
import { OrganizationSlug } from "./organizations.js";
import { defineRoute } from "./route.js";

const ProjectParams = z.object({ projectId: z.uuid() });
const ShareParams = ProjectParams.extend({ shareId: z.uuid() });
const OrgParams = z.object({ orgId: z.uuid() });
const PortalDocumentParams = ProjectParams.extend({ documentId: z.uuid() });
const Iso = z.iso.datetime({ offset: true });
const DateOnly = z.iso.date();
const Person = z.object({ id: z.uuid(), name: z.string() });

/** What a share carries (FR-10.4, OQ-052); same values as `SHARE_PERMISSIONS` in @pip/domain. */
export const SHARE_PERMISSIONS = [
  "read_only",
  "task_visibility",
  "document_visibility",
  "approval",
  "comment",
] as const;
export const SharePermission = z.enum(SHARE_PERMISSIONS);
export type SharePermission = z.infer<typeof SharePermission>;

/** At least one flag; repeats are ignored. */
const Permissions = z.array(SharePermission).min(1).max(SHARE_PERMISSIONS.length);

export const ProjectShare = z.object({
  id: z.uuid(),
  project_id: z.uuid(),
  shared_with: z.object({ id: z.uuid(), name: z.string() }),
  permissions: z.array(SharePermission),
  created_by: Person.nullable(),
  created_at: Iso,
  /** Set once revoked; a revoked share grants nothing and is kept as history. */
  revoked_at: Iso.nullable(),
  revoked_by: Person.nullable(),
});
export type ProjectShare = z.infer<typeof ProjectShare>;

export const CreateProjectShareBody = z.object({
  /** The organization to share with, by its slug (OQ-166). */
  organization_slug: OrganizationSlug,
  permissions: Permissions,
});
export type CreateProjectShareBody = z.infer<typeof CreateProjectShareBody>;

export const UpdateProjectShareBody = z.object({ permissions: Permissions });
export type UpdateProjectShareBody = z.infer<typeof UpdateProjectShareBody>;

/** A project shared with the caller's organization, as its project list shows it. */
export const SharedProject = z.object({
  share_id: z.uuid(),
  project: z.object({ id: z.uuid(), name: z.string(), status: z.string() }),
  /** The organization the project belongs to. */
  organization: z.object({ id: z.uuid(), name: z.string() }),
  permissions: z.array(SharePermission),
  shared_at: Iso,
});
export type SharedProject = z.infer<typeof SharedProject>;

export const PortalTask = z.object({
  id: z.uuid(),
  title: z.string(),
  status: z.string(),
  type: z.string(),
  milestone_id: z.uuid().nullable(),
  due_date: DateOnly.nullable(),
  updated_at: Iso,
});
export type PortalTask = z.infer<typeof PortalTask>;

/** The portal's project page (FR-6.5): only what the share lets the client see (BR-014, OQ-167). */
export const PortalProject = z.object({
  share_id: z.uuid(),
  permissions: z.array(SharePermission),
  project: z.object({
    id: z.uuid(),
    name: z.string(),
    description: z.string().nullable(),
    status: z.string(),
    start_date: DateOnly.nullable(),
    target_date: DateOnly.nullable(),
  }),
  /** The organization the project belongs to. */
  organization: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  milestones: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      description: z.string().nullable(),
      status: z.string(),
      target_date: DateOnly.nullable(),
      /** Null without `task_visibility`. */
      tasks: z.object({ total: z.number().int(), done: z.number().int() }).nullable(),
    }),
  ),
  /** Completed deliverables: completed milestones are in `milestones`; done tasks, latest first (task_visibility). */
  completed_tasks: z.array(PortalTask),
  /** Upcoming work: open tasks by due date (task_visibility). */
  upcoming_tasks: z.array(PortalTask),
  /** Approvals asked of the client and not yet decided. */
  pending_approvals: z.array(
    z.object({
      id: z.uuid(),
      entity_type: z.string(),
      change_request: z.object({ id: z.uuid(), code: z.string(), title: z.string() }).nullable(),
      /** The requirement version asked about (T-081). */
      requirement: z
        .object({ id: z.uuid(), code: z.string(), title: z.string(), version: z.number().int().positive() })
        .nullable(),
      /** The milestone asked about, for a deliverable (T-081). */
      milestone: z.object({ id: z.uuid(), name: z.string() }).nullable(),
      created_at: Iso,
    }),
  ),
  /** Change requests past draft, latest change first. */
  change_requests: z.array(
    z.object({
      id: z.uuid(),
      code: z.string(),
      title: z.string(),
      reason: z.string(),
      status: z.string(),
      updated_at: Iso,
    }),
  ),
  /** Release notes: the project's releases, newest first. */
  releases: z.array(
    z.object({ id: z.uuid(), tag: z.string(), name: z.string().nullable(), published_at: Iso.nullable() }),
  ),
  /** Shared documents (document_visibility); 0 without it. */
  document_count: z.number().int().nonnegative(),
});
export type PortalProject = z.infer<typeof PortalProject>;

export const PortalDocument = z.object({
  id: z.uuid(),
  title: z.string(),
  type: DocumentCategory,
  format: DocumentFormat,
  version: z.number().int().positive(),
  updated_at: Iso,
});
export type PortalDocument = z.infer<typeof PortalDocument>;

export const PortalDocumentDetail = PortalDocument.extend({ content: z.string() });
export type PortalDocumentDetail = z.infer<typeof PortalDocumentDetail>;

export const listProjectSharesRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/shares",
  operationId: "listProjectShares",
  summary: "The project's shares, live first, revoked ones kept as history (project.manage; FR-10.3)",
  tag: "sharing",
  auth: "member",
  params: ProjectParams,
  responses: { 200: z.object({ items: z.array(ProjectShare) }) },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const createProjectShareRoute = defineRoute({
  method: "POST",
  path: "/api/projects/:projectId/shares",
  operationId: "createProjectShare",
  summary:
    "Share the project with another organization, with explicit permissions; audited (project.manage; AC-27)",
  tag: "sharing",
  auth: "member",
  params: ProjectParams,
  body: CreateProjectShareBody,
  responses: { 201: ProjectShare },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "already_shared"],
});

export const updateProjectShareRoute = defineRoute({
  method: "PATCH",
  path: "/api/projects/:projectId/shares/:shareId",
  operationId: "updateProjectShare",
  summary: "Replace a live share's permissions; audited (project.manage; FR-10.4)",
  tag: "sharing",
  auth: "member",
  params: ShareParams,
  body: UpdateProjectShareBody,
  responses: { 200: ProjectShare },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const revokeProjectShareRoute = defineRoute({
  method: "DELETE",
  path: "/api/projects/:projectId/shares/:shareId",
  operationId: "revokeProjectShare",
  summary: "Revoke a share: the next REST, MCP or SSE request of its members is refused; audited (AC-28)",
  tag: "sharing",
  auth: "member",
  params: ShareParams,
  responses: { 200: ProjectShare },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const listSharedProjectsRoute = defineRoute({
  method: "GET",
  path: "/api/organizations/:orgId/shared-projects",
  operationId: "listSharedProjects",
  summary: "Projects other organizations share with this one, by name (active members; AC-23)",
  tag: "sharing",
  auth: "member",
  params: OrgParams,
  responses: { 200: z.object({ items: z.array(SharedProject) }) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const getPortalProjectRoute = defineRoute({
  method: "GET",
  path: "/api/portal/projects/:projectId",
  operationId: "getPortalProject",
  summary: "A project shared with the caller's organization, as the client portal shows it (FR-6.5, AC-23)",
  tag: "sharing",
  auth: "member",
  params: ProjectParams,
  responses: { 200: PortalProject },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const listPortalDocumentsRoute = defineRoute({
  method: "GET",
  path: "/api/portal/projects/:projectId/documents",
  operationId: "listPortalDocuments",
  summary: "The shared project's documents with visibility shared, by title (document_visibility; BR-014)",
  tag: "sharing",
  auth: "member",
  params: ProjectParams,
  responses: { 200: z.object({ items: z.array(PortalDocument) }) },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const getPortalDocumentRoute = defineRoute({
  method: "GET",
  path: "/api/portal/projects/:projectId/documents/:documentId",
  operationId: "getPortalDocument",
  summary: "One shared document with its content (document_visibility; BR-014)",
  tag: "sharing",
  auth: "member",
  params: PortalDocumentParams,
  responses: { 200: PortalDocumentDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const SHARE_ROUTES = [
  listProjectSharesRoute,
  createProjectShareRoute,
  updateProjectShareRoute,
  revokeProjectShareRoute,
  listSharedProjectsRoute,
  getPortalProjectRoute,
  listPortalDocumentsRoute,
  getPortalDocumentRoute,
] as const;
