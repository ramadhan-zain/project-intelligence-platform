// The caller's standing in an organization, for organization-scoped routes (T-017 permissions, T-031, T-119).
import { type Database, listMemberships } from "@pip/db";
import { type Actor, can, type MembershipStatus, type OrganizationRole } from "@pip/domain";
import { HttpError } from "./errors.js";
import type { Principal } from "./principal.js";

export interface OrganizationStanding {
  role: OrganizationRole;
  organizationName: string;
  actor: Actor;
}

/** The caller's active membership in `orgId`. Not an active member → `404 not_found` (no leak). */
export async function requireMember(
  db: Database,
  principal: Principal,
  orgId: string,
): Promise<OrganizationStanding> {
  const memberships = await listMemberships(db, principal.userId);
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
  const own = memberships.find((m) => m.organization.id === orgId && m.status === "active");
  if (!own) throw new HttpError("not_found", "Organization not found");
  return { role: own.role as OrganizationRole, organizationName: own.organization.name, actor };
}

/** As `requireMember`, and the caller may manage the organization (owner, admin); else `403 forbidden`. */
export async function requireAdmin(
  db: Database,
  principal: Principal,
  orgId: string,
  refusal = "Only owners and admins manage the organization",
): Promise<OrganizationStanding> {
  const standing = await requireMember(db, principal, orgId);
  if (!can(standing.actor, "organization.manage", { organizationId: orgId })) {
    throw new HttpError("forbidden", refusal);
  }
  return standing;
}
