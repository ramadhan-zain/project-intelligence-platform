// Project shares and the client portal (T-082, FR-10.3, FR-10.4, FR-6.5, BR-014, BR-015, AC-23, AC-27, AC-28;
// OQ-052, OQ-166 – OQ-169). Sharing, changing and revoking need `project.manage` in the project's organization and
// are audited. The portal routes serve members of the shared-with organization: `requireShare` reads the live share
// on every request, and the reads run in that organization's own tenant (`withShare`), where only the `share_read`
// policies reach the project's rows. A project or share the caller may not see is `404`.
import {
  createProjectShareRoute,
  getPortalDocumentRoute,
  getPortalProjectRoute,
  listPortalDocumentsRoute,
  listProjectSharesRoute,
  listSharedProjectsRoute,
  type PortalDocument as PortalDocumentBody,
  type PortalProject,
  type PortalTask as PortalTaskBody,
  type ProjectShare as ProjectShareBody,
  revokeProjectShareRoute,
  updateProjectShareRoute,
} from "@pip/contracts";
import {
  createProjectShare,
  type Database,
  findOrganizationBySlug,
  getPortalDocument,
  getPortalOverview,
  listPortalDocuments,
  listProjectShares,
  listSharedProjects,
  OwnOrganizationShareError,
  type PortalDocument,
  type PortalTask,
  type ProjectShareRecord,
  revokeProjectShare,
  ShareExistsError,
  updateProjectShare,
  withShare,
  withTenant,
} from "@pip/db";
import { can } from "@pip/domain";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { requireMember, requireProject, requireShare, type ShareStanding } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";

export interface ShareDeps {
  db: Database;
}

const MANAGE_REFUSAL = "Only owners, admins and the project's managers share the project";
const DOCUMENTS_REFUSAL = "This share does not include documents";
const iso = (d: Date) => d.toISOString();
const isoOrNull = (d: Date | null) => (d ? d.toISOString() : null);
const shareNotFound = () => new HttpError("not_found", "Share not found");

function toShareBody(s: ProjectShareRecord): ProjectShareBody {
  return {
    id: s.id,
    project_id: s.projectId,
    shared_with: s.sharedWith,
    permissions: s.permissions,
    created_by: s.createdBy,
    created_at: iso(s.createdAt),
    revoked_at: isoOrNull(s.revokedAt),
    revoked_by: s.revokedBy,
  };
}

const toTask = (t: PortalTask): PortalTaskBody => ({
  id: t.id,
  title: t.title,
  status: t.status,
  type: t.type,
  milestone_id: t.milestoneId,
  due_date: t.dueDate,
  updated_at: iso(t.updatedAt),
});

const toDocument = (d: PortalDocument): PortalDocumentBody => ({
  id: d.id,
  title: d.title,
  type: d.type as PortalDocumentBody["type"],
  format: d.format as PortalDocumentBody["format"],
  version: d.version,
  updated_at: iso(d.updatedAt),
});

const shareTenant = (principal: Principal, s: ShareStanding) => ({
  orgId: s.orgId,
  userId: principal.userId,
  projectId: s.projectId,
});

/** The share standing, refusing a portal document read the share does not carry. */
async function requireDocuments(db: Database, principal: Principal, projectId: string) {
  const standing = await requireShare(db, principal, projectId);
  if (!standing.permissions.includes("document_visibility")) {
    throw new HttpError("forbidden", DOCUMENTS_REFUSAL);
  }
  return standing;
}

export function registerShareRoutes(app: FastifyInstance, { db }: ShareDeps): void {
  registerRoute(app, listProjectSharesRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    const items = await withTenant(db, { orgId: standing.orgId, userId: principal.userId }, (tx) =>
      listProjectShares(tx, params.projectId),
    );
    return { items: items.map(toShareBody) };
  });

  registerRoute(app, createProjectShareRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    try {
      const share = await withTenant(db, { orgId: standing.orgId, userId: principal.userId }, async (tx) => {
        const target = await findOrganizationBySlug(tx, body.organization_slug);
        if (!target) {
          throw new HttpError("not_found", "No organization has this slug", {
            issues: [{ field: "body.organization_slug", message: "No organization has this slug" }],
          });
        }
        return createProjectShare(tx, {
          projectId: params.projectId,
          sharedWithOrganizationId: target.id,
          permissions: body.permissions,
        });
      });
      reply.code(201);
      return toShareBody(share);
    } catch (err) {
      if (err instanceof ShareExistsError) {
        throw new HttpError("already_shared", "The project is shared with this organization already");
      }
      if (err instanceof OwnOrganizationShareError) {
        throw new HttpError("validation_failed", "Share the project with another organization", {
          issues: [{ field: "body.organization_slug", message: "This is the project's own organization" }],
        });
      }
      throw err;
    }
  });

  registerRoute(app, updateProjectShareRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    const share = await withTenant(db, { orgId: standing.orgId, userId: principal.userId }, (tx) =>
      updateProjectShare(tx, params.projectId, params.shareId, body.permissions),
    );
    if (!share) throw shareNotFound();
    return toShareBody(share);
  });

  registerRoute(app, revokeProjectShareRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    const share = await withTenant(db, { orgId: standing.orgId, userId: principal.userId }, (tx) =>
      revokeProjectShare(tx, params.projectId, params.shareId),
    );
    if (!share) throw shareNotFound();
    return toShareBody(share);
  });

  registerRoute(app, listSharedProjectsRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    if (principal.token && principal.token.organizationId !== params.orgId) {
      throw new HttpError("not_found", "Organization not found");
    }
    await requireMember(db, principal, params.orgId);
    const items = await listSharedProjects(db, { orgId: params.orgId, userId: principal.userId });
    return {
      items: items.map((e) => ({
        share_id: e.shareId,
        project: e.project,
        organization: e.organization,
        permissions: e.permissions,
        shared_at: iso(e.sharedAt),
      })),
    };
  });

  registerRoute(app, getPortalProjectRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireShare(db, principal, params.projectId);
    const overview = await withShare(db, shareTenant(principal, standing), (tx) =>
      getPortalOverview(tx, params.projectId),
    );
    if (!overview) throw new HttpError("not_found", "Project not found");
    const body: PortalProject = {
      share_id: standing.shareId,
      permissions: standing.permissions,
      project: {
        id: overview.project.id,
        name: overview.project.name,
        description: overview.project.description,
        status: overview.project.status,
        start_date: overview.project.startDate,
        target_date: overview.project.targetDate,
      },
      organization: overview.organization,
      milestones: overview.milestones.map((m) => ({
        id: m.id,
        name: m.name,
        description: m.description,
        status: m.status,
        target_date: m.targetDate,
        tasks: m.tasks,
      })),
      completed_tasks: overview.completedTasks.map(toTask),
      upcoming_tasks: overview.upcomingTasks.map(toTask),
      pending_approvals: overview.pendingApprovals.map((a) => ({
        id: a.id,
        entity_type: a.entityType,
        change_request: a.changeRequest,
        requirement: a.requirement,
        milestone: a.milestone,
        created_at: iso(a.createdAt),
      })),
      change_requests: overview.changeRequests.map((c) => ({
        id: c.id,
        code: c.code,
        title: c.title,
        reason: c.reason,
        status: c.status,
        updated_at: iso(c.updatedAt),
      })),
      releases: overview.releases.map((r) => ({
        id: r.id,
        tag: r.tag,
        name: r.name,
        published_at: isoOrNull(r.publishedAt),
      })),
      document_count: overview.documentCount,
    };
    // Defence in depth: the share flags and RLS agree on what the client sees (BR-014).
    if (!can(standing.actor, "task.read", standing.resource)) {
      body.completed_tasks = [];
      body.upcoming_tasks = [];
    }
    return body;
  });

  registerRoute(app, listPortalDocumentsRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireDocuments(db, principal, params.projectId);
    const items = await withShare(db, shareTenant(principal, standing), (tx) =>
      listPortalDocuments(tx, params.projectId),
    );
    return { items: items.map(toDocument) };
  });

  registerRoute(app, getPortalDocumentRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireDocuments(db, principal, params.projectId);
    const doc = await withShare(db, shareTenant(principal, standing), (tx) =>
      getPortalDocument(tx, params.projectId, params.documentId),
    );
    if (!doc) throw new HttpError("not_found", "Document not found");
    return { ...toDocument(doc), content: doc.content };
  });
}
