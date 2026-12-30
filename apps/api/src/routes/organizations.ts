// Organization creation (T-120, OQ-055, OQ-078): any signed-in user, who becomes its owner. Settings and members
// (T-031, FR-1.1, FR-1.2, R-03, R-04, OQ-067–OQ-069): every active member reads; owners and admins change (T-017
// `organization.manage`). Creation and membership changes are audited in the data layer.
import {
  createOrganizationRoute,
  getOrganizationRoute,
  listMembersRoute,
  type OrganizationMember as MemberBody,
  type Organization as OrganizationBody,
  parseSort,
  removeMemberRoute,
  updateMemberRoute,
  updateOrganizationRoute,
} from "@pip/contracts";
import {
  type AuthorizeMemberChange,
  createOrganization,
  type Database,
  getOrganization,
  LastOwnerError,
  listMembers,
  type Member,
  MemberInUseError,
  type Organization,
  removeMember,
  SlugTakenError,
  updateMember,
  updateOrganization,
  VersionConflictError,
  withTenant,
} from "@pip/db";
import { canChangeMembership, type OrganizationRole } from "@pip/domain";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { decodeCursor, ifMatchVersion, nextCursor } from "../lib/http.js";
import { requireAdmin, requireMember } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";

export interface OrganizationDeps {
  db: Database;
}

function toOrganizationBody(org: Organization): OrganizationBody {
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    settings: org.settings,
    created_at: org.createdAt.toISOString(),
    version: org.version,
  };
}

function toMemberBody(member: Member): MemberBody {
  return {
    id: member.id,
    user: member.user,
    role: member.role,
    status: member.status,
    joined_at: member.joinedAt.toISOString(),
    is_last_owner: member.isLastOwner,
  };
}

const organizationNotFound = () => new HttpError("not_found", "Organization not found");
const memberNotFound = () => new HttpError("not_found", "Member not found");

function toMemberHttpError(err: unknown): unknown {
  if (err instanceof LastOwnerError) {
    return new HttpError("last_owner", "The last active owner cannot be demoted, suspended or removed");
  }
  if (err instanceof MemberInUseError) {
    return new HttpError(
      "member_in_use",
      "This member is still a task assignee, a project manager or holds API tokens; suspend them instead",
    );
  }
  return err;
}

/**
 * Refuses, inside the transaction and with the organization locked, a change the caller may not make (OQ-067):
 * their role is read again there, so a concurrent demotion or suspension of the caller is seen.
 */
function authorizeChange(nextRole?: OrganizationRole): AuthorizeMemberChange {
  return (target, actor) => {
    if (actor?.status !== "active" || !canChangeMembership(actor.role, target.role, nextRole)) {
      throw new HttpError("forbidden", "Only an owner changes an owner's membership or grants owner");
    }
  };
}

export function registerOrganizationRoutes(app: FastifyInstance, { db }: OrganizationDeps): void {
  const tenant = (principal: Principal, orgId: string) => ({ orgId, userId: principal.userId });

  registerRoute(app, createOrganizationRoute, async ({ body, req, reply }) => {
    const principal = req.principal as Principal;
    try {
      const org = await createOrganization(db, principal.userId, { name: body.name, slug: body.slug });
      reply.code(201);
      return toOrganizationBody(org);
    } catch (err) {
      if (err instanceof SlugTakenError)
        throw new HttpError("slug_taken", "Another organization uses this slug");
      throw err;
    }
  });

  registerRoute(app, getOrganizationRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    await requireMember(db, principal, params.orgId);
    const org = await withTenant(db, tenant(principal, params.orgId), getOrganization);
    if (!org) throw organizationNotFound();
    return toOrganizationBody(org);
  });

  registerRoute(app, updateOrganizationRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    await requireAdmin(db, principal, params.orgId);
    const version = ifMatchVersion(req);
    try {
      const org = await withTenant(db, tenant(principal, params.orgId), (tx) =>
        updateOrganization(tx, version, {
          name: body.name,
          slug: body.slug,
          timeZone: body.settings?.time_zone,
        }),
      );
      if (!org) throw organizationNotFound();
      return toOrganizationBody(org);
    } catch (err) {
      if (err instanceof VersionConflictError) {
        throw new HttpError("version_conflict", "The organization changed since you read it", {
          current: toOrganizationBody(err.current as Organization),
        });
      }
      if (err instanceof SlugTakenError) {
        throw new HttpError("slug_taken", "Another organization uses this slug");
      }
      throw err;
    }
  });

  registerRoute(app, listMembersRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    await requireMember(db, principal, params.orgId);
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, tenant(principal, params.orgId), (tx) =>
      listMembers(tx, {
        q: query.q,
        roles: query.role,
        statuses: query.status,
        sort: parseSort(query.sort),
        offset,
        limit: query.limit,
      }),
    );
    return { items: items.map(toMemberBody), next_cursor: nextCursor(offset, items.length, total), total };
  });

  registerRoute(app, updateMemberRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    await requireAdmin(db, principal, params.orgId);
    try {
      const member = await withTenant(db, tenant(principal, params.orgId), (tx) =>
        updateMember(tx, params.memberId, body, authorizeChange(body.role)),
      );
      if (!member) throw memberNotFound();
      return toMemberBody(member);
    } catch (err) {
      throw toMemberHttpError(err);
    }
  });

  registerRoute(app, removeMemberRoute, async ({ params, req, reply }) => {
    const principal = req.principal as Principal;
    await requireAdmin(db, principal, params.orgId);
    try {
      const removed = await withTenant(db, tenant(principal, params.orgId), (tx) =>
        removeMember(tx, params.memberId, authorizeChange()),
      );
      if (!removed) throw memberNotFound();
    } catch (err) {
      throw toMemberHttpError(err);
    }
    reply.code(204);
    return null;
  });
}
