// The caller's standing in an organization or a project, for scoped routes (T-017 permissions, T-031, T-032,
// T-119). Grants are read on every request (NFR-17).
import {
  type Database,
  findProjectOrganization,
  findProjectShares,
  findRepositoryScope,
  findTaskScope,
  getProject,
  listMemberships,
  type Project,
  withTenant,
} from "@pip/db";
import {
  type Action,
  type Actor,
  can,
  type MembershipStatus,
  type OrganizationRole,
  type Resource,
  type SharePermission,
} from "@pip/domain";
import { HttpError } from "./errors.js";
import type { Principal } from "./principal.js";

/** What the standing checks read of a caller: who they are, and the token they came with (MCP, T-063). */
export type Caller = Pick<Principal, "userId" | "token">;

export interface OrganizationStanding {
  role: OrganizationRole;
  organizationName: string;
  actor: Actor;
}

export interface ProjectStanding {
  orgId: string;
  project: Project;
  /** The caller's grants, their role in this project included. */
  actor: Actor;
  resource: Resource;
}

/**
 * The caller's organization memberships as an actor without project roles. An API token sees only its own
 * organization (OQ-137): every other one is as if the user were not a member.
 */
async function loadActor(db: Database, principal: Caller) {
  const all = await listMemberships(db, principal.userId);
  const memberships = principal.token
    ? all.filter((m) => m.organization.id === principal.token?.organizationId)
    : all;
  const actor: Actor = {
    userId: principal.userId,
    organizations: memberships.map((m) => ({
      organizationId: m.organization.id,
      role: m.role as OrganizationRole,
      status: m.status as MembershipStatus,
    })),
    projects: [],
    shares: [],
  };
  return { memberships, actor };
}

/** The caller's active membership in `orgId`. Not an active member → `404 not_found` (no leak). */
export async function requireMember(
  db: Database,
  principal: Caller,
  orgId: string,
): Promise<OrganizationStanding> {
  const { memberships, actor } = await loadActor(db, principal);
  const own = memberships.find((m) => m.organization.id === orgId && m.status === "active");
  if (!own) throw new HttpError("not_found", "Organization not found");
  return { role: own.role as OrganizationRole, organizationName: own.organization.name, actor };
}

/** As `requireMember`, and the caller may manage the organization (owner, admin); else `403 forbidden`. */
export async function requireAdmin(
  db: Database,
  principal: Caller,
  orgId: string,
  refusal = "Only owners and admins manage the organization",
): Promise<OrganizationStanding> {
  const standing = await requireMember(db, principal, orgId);
  if (!can(standing.actor, "organization.manage", { organizationId: orgId })) {
    throw new HttpError("forbidden", refusal);
  }
  return standing;
}

/** The actor with their role in `project`, and the project as a permission resource. */
export function projectGrants(actor: Actor, project: Project): { actor: Actor; resource: Resource } {
  return {
    actor: {
      ...actor,
      projects: project.myRole ? [{ projectId: project.id, role: project.myRole }] : [],
    },
    resource: {
      organizationId: project.organizationId,
      projectId: project.id,
      projectVisibility: project.visibility,
    },
  };
}

/**
 * The project and the caller's grants on it, if they may take `action` there. A project they may not read is
 * `404 not_found`, whether or not it exists (OQ-070); one they read but may not act on is `403 forbidden`.
 */
export async function requireProject(
  db: Database,
  principal: Caller,
  projectId: string,
  action: Action = "project.read",
  refusal = "Only owners, admins and the project's managers manage the project",
): Promise<ProjectStanding> {
  const notFound = () => new HttpError("not_found", "Project not found");
  const orgId = await findProjectOrganization(db, principal.userId, projectId);
  if (!orgId || (principal.token && principal.token.organizationId !== orgId)) throw notFound();
  const project = await withTenant(db, { orgId, userId: principal.userId }, (tx) =>
    getProject(tx, projectId),
  );
  if (!project) throw notFound();
  const { actor } = await loadActor(db, principal);
  const grants = projectGrants(actor, project);
  if (!can(grants.actor, "project.read", grants.resource)) throw notFound();
  if (!can(grants.actor, action, grants.resource)) throw new HttpError("forbidden", refusal);
  return { orgId, project, ...grants };
}

/**
 * As `requireProject`, for the project of a task named by id alone (OQ-091). A task the caller may not read
 * is `404 not_found`, whether or not it exists.
 */
export async function requireTask(
  db: Database,
  principal: Caller,
  taskId: string,
  action: Action = "task.read",
  refusal = "Your project role does not allow changing tasks",
): Promise<ProjectStanding> {
  const scope = await findTaskScope(db, principal.userId, taskId);
  if (!scope) throw new HttpError("not_found", "Task not found");
  try {
    return await requireProject(db, principal, scope.projectId, action, refusal);
  } catch (err) {
    if (err instanceof HttpError && err.code === "not_found")
      throw new HttpError("not_found", "Task not found");
    throw err;
  }
}

/**
 * As `requireProject`, for the project of a repository named by id alone. A repository the caller may not read
 * is `404 not_found`, whether or not it exists.
 */
export async function requireRepository(
  db: Database,
  principal: Caller,
  repositoryId: string,
  action: Action,
  refusal: string,
): Promise<ProjectStanding> {
  const scope = await findRepositoryScope(db, principal.userId, repositoryId);
  if (!scope) throw new HttpError("not_found", "Repository not found");
  try {
    return await requireProject(db, principal, scope.projectId, action, refusal);
  } catch (err) {
    if (err instanceof HttpError && err.code === "not_found")
      throw new HttpError("not_found", "Repository not found");
    throw err;
  }
}

/** A member of an organization a project is shared with, reaching it through that live share (T-082). */
export interface ShareStanding {
  shareId: string;
  /** The caller's own organization, which holds the share: the tenant of every portal read (BR-015). */
  orgId: string;
  /** The project's organization. */
  projectOrgId: string;
  projectId: string;
  permissions: SharePermission[];
  /** The caller's grants with this share; `can` decides through its flags (OQ-052). */
  actor: Actor;
  resource: Resource;
}

/**
 * The live share through which the caller reaches `projectId`, read again on every request so a revoked share or
 * an ended membership answers `404 not_found` at once (AC-28, NFR-17). An API token reaches only shares held by
 * its own organization (OQ-137). Members of the project's own organization use `requireProject` instead.
 */
export async function requireShare(
  db: Database,
  principal: Caller,
  projectId: string,
): Promise<ShareStanding> {
  const grants = await findProjectShares(db, principal.userId, projectId);
  const grant = principal.token
    ? grants.find((g) => g.sharedWithOrganizationId === principal.token?.organizationId)
    : grants[0];
  if (!grant) throw new HttpError("not_found", "Project not found");
  const { actor } = await loadActor(db, principal);
  const withShare: Actor = {
    ...actor,
    shares: [
      {
        projectId,
        organizationId: grant.sharedWithOrganizationId,
        permissions: grant.permissions,
        revokedAt: null,
      },
    ],
  };
  const resource: Resource = { organizationId: grant.organizationId, projectId };
  if (!can(withShare, "project.read", resource)) throw new HttpError("not_found", "Project not found");
  return {
    shareId: grant.shareId,
    orgId: grant.sharedWithOrganizationId,
    projectOrgId: grant.organizationId,
    projectId,
    permissions: grant.permissions,
    actor: withShare,
    resource,
  };
}
