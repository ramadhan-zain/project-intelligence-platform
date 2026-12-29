// Permission evaluation (T-017): FR-1.5, FR-10.2, FR-10.4, BR-014, BR-015.
// Matrix: ARCHITECTURE.md §6 (OQ-007). Org members without a project role: OQ-051. Share flags: OQ-052.
// Designer approvals: OQ-053. Private documents are creator only (OQ-045).

/** Organization roles (OQ-007); the same values as `ORGANIZATION_ROLES` in `@pip/db`. */
export const ORGANIZATION_ROLES = ["owner", "admin", "member"] as const;
export type OrganizationRole = (typeof ORGANIZATION_ROLES)[number];

/** Project roles (OQ-007); the same values as `PROJECT_ROLES` in `@pip/db`. */
export const PROJECT_ROLES = ["manager", "developer", "designer", "qa", "viewer", "client"] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

export const MEMBERSHIP_STATUSES = ["invited", "active", "suspended"] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export const PROJECT_VISIBILITIES = ["organization", "members"] as const;
export type ProjectVisibility = (typeof PROJECT_VISIBILITIES)[number];

export const DOCUMENT_VISIBILITIES = ["organization", "project", "shared", "private"] as const;
export type DocumentVisibility = (typeof DOCUMENT_VISIBILITIES)[number];

/** Permissions a project share carries (FR-10.4). */
export const SHARE_PERMISSIONS = [
  "read_only",
  "task_visibility",
  "document_visibility",
  "approval",
  "comment",
] as const;
export type SharePermission = (typeof SHARE_PERMISSIONS)[number];

/** What an approval decides on (OQ-037); a designer approves only `design_reference` (OQ-053). */
export const APPROVAL_TARGETS = ["requirement", "change_request", "deliverable", "design_reference"] as const;
export type ApprovalTarget = (typeof APPROVAL_TARGETS)[number];

export const ACTIONS = [
  "organization.manage",
  "project.create",
  "project.manage",
  "project.read",
  "task.read",
  "activity.read",
  "document.read",
  "task.write",
  "document.write",
  "comment.write",
  "requirement.read",
  "requirement.create",
  "change_request.create",
  "approval.decide",
  "qa_result.write",
  "design_reference.write",
] as const;
export type Action = (typeof ACTIONS)[number];

export interface OrganizationMembership {
  organizationId: string;
  role: OrganizationRole;
  status: MembershipStatus;
}

export interface ProjectMembership {
  projectId: string;
  role: ProjectRole;
}

/** A project shared with another organization (FR-10.3); `organizationId` is the organization it is shared with. */
export interface ProjectShare {
  projectId: string;
  organizationId: string;
  permissions: readonly SharePermission[];
  revokedAt: Date | null;
}

/** The current grants of one user, read on every request (NFR-17). */
export interface Actor {
  userId: string;
  organizations: readonly OrganizationMembership[];
  projects: readonly ProjectMembership[];
  shares: readonly ProjectShare[];
}

/** What is acted on. `projectId` is absent only for organization-level actions. */
export interface Resource {
  organizationId: string;
  projectId?: string;
  projectVisibility?: ProjectVisibility;
  /** Required for `document.read`. */
  document?: { visibility: DocumentVisibility; createdBy: string | null };
  /** Required for `approval.decide`. */
  approvalTarget?: ApprovalTarget;
}

/** Matrix columns for members of the project's own organization; owner and admin share one column. */
type InternalColumn = "admin" | "manager" | "developer" | "designer" | "qa" | "viewer";

const ALL: readonly InternalColumn[] = ["admin", "manager", "developer", "designer", "qa", "viewer"];
const WRITERS: readonly InternalColumn[] = ["admin", "manager", "developer", "designer", "qa"];

/** ARCHITECTURE.md §6, one entry per action. */
const MATRIX: Record<Action, readonly InternalColumn[]> = {
  "organization.manage": ["admin"],
  "project.create": ["admin"],
  "project.manage": ["admin", "manager"],
  "project.read": ALL,
  "task.read": ALL,
  "activity.read": ALL,
  "document.read": ALL,
  "task.write": WRITERS,
  /** Create and edit native documents (S-10, T-035); restore and delete also need to be its creator or a manager. */
  "document.write": WRITERS,
  "comment.write": WRITERS,
  /** Read requirements and their versions (T-080); not granted through a share yet (T-082). */
  "requirement.read": ALL,
  /** Create requirements, edit them (each edit a new draft version) and set their status (T-080, OQ-155). */
  "requirement.create": ["admin", "manager"],
  "change_request.create": ["admin", "manager"],
  "approval.decide": ["admin", "manager", "designer"],
  "qa_result.write": ["admin", "manager", "qa"],
  /** Publish and edit design references and ask for their review (T-083, OQ-156); reading needs `requirement.read`. */
  "design_reference.write": ["admin", "manager", "designer"],
};

/** Actions a live share can grant, with the flag each needs (OQ-052). Anything absent is never granted. */
const SHARE_GRANTS: Partial<Record<Action, SharePermission | "any">> = {
  "project.read": "any",
  "task.read": "task_visibility",
  "document.read": "document_visibility",
  "comment.write": "comment",
  "approval.decide": "approval",
  "change_request.create": "approval",
};

/** Actions on the organization itself: their resource names no project. */
const ORGANIZATION_ACTIONS: ReadonlySet<Action> = new Set(["organization.manage", "project.create"]);

const SHARE_WRITES: ReadonlySet<Action> = new Set([
  "comment.write",
  "approval.decide",
  "change_request.create",
]);

/** Whether `actor` may perform `action` on `resource`. Pure; denies whatever is not granted. */
export function can(actor: Actor, action: Action, resource: Resource): boolean {
  if (action === "document.read" && !resource.document) return false;
  if (action === "approval.decide" && !resource.approvalTarget) return false;
  // An organization action names no project; every other action names one.
  if (ORGANIZATION_ACTIONS.has(action) !== !resource.projectId) return false;
  return internalAllows(actor, action, resource) || shareAllows(actor, action, resource);
}

function internalAllows(actor: Actor, action: Action, resource: Resource): boolean {
  const membership = actor.organizations.find(
    (m) => m.organizationId === resource.organizationId && m.status === "active",
  );
  if (!membership) return false;

  const doc = resource.document;
  if (action === "document.read" && doc?.visibility === "private") {
    return doc.createdBy === actor.userId;
  }
  // An organization-visible document is open to every active member of the organization (OQ-051).
  if (action === "document.read" && doc?.visibility === "organization") return true;

  const column = internalColumn(actor, membership, resource);
  if (!column || !MATRIX[action].includes(column)) return false;
  if (action === "approval.decide" && column === "designer") {
    return resource.approvalTarget === "design_reference";
  }
  return true;
}

function internalColumn(
  actor: Actor,
  membership: OrganizationMembership,
  resource: Resource,
): InternalColumn | null {
  if (membership.role === "owner" || membership.role === "admin") return "admin";
  if (!resource.projectId) return null;
  const project = actor.projects.find((p) => p.projectId === resource.projectId);
  // `client` is the label for share-derived access; as a project role it grants nothing (OQ-052).
  if (project && project.role !== "client") return project.role;
  return resource.projectVisibility === "organization" ? "viewer" : null;
}

function shareAllows(actor: Actor, action: Action, resource: Resource): boolean {
  const needs = SHARE_GRANTS[action];
  if (!needs || !resource.projectId) return false;
  // Only shared documents reach a client (BR-014).
  if (action === "document.read" && resource.document?.visibility !== "shared") return false;

  return actor.shares.some((share) => {
    // A share covers its own project and nothing else of the originating organization (BR-015).
    if (share.projectId !== resource.projectId || share.revokedAt !== null) return false;
    if (share.organizationId === resource.organizationId) return false;
    const member = actor.organizations.some(
      (m) => m.organizationId === share.organizationId && m.status === "active",
    );
    if (!member) return false;
    if (SHARE_WRITES.has(action) && share.permissions.includes("read_only")) return false;
    return needs === "any" || share.permissions.includes(needs);
  });
}

/**
 * Whether an active member with `actorRole` may change or remove a membership that has `targetRole`, giving it
 * `nextRole` if a role is being set (OQ-067). An owner changes any membership; an admin only admins and members
 * and never grants owner; a member none. The last-owner rule needs the owner count and is the data layer's.
 */
export function canChangeMembership(
  actorRole: OrganizationRole,
  targetRole: OrganizationRole,
  nextRole?: OrganizationRole,
): boolean {
  if (actorRole === "owner") return true;
  if (actorRole !== "admin") return false;
  return targetRole !== "owner" && nextRole !== "owner";
}
