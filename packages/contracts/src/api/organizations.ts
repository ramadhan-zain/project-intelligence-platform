// Organization creation (T-120), settings and members (T-031, FR-1.1, FR-1.2, R-03, R-04, OQ-067–OQ-069). Every active member reads;
// owners and admins change. The last active owner cannot be demoted, suspended or removed (`409 last_owner`).
import { z } from "zod";
import { MembershipStatus, OrganizationRole } from "../enums.js";
import { SessionUser } from "./auth.js";
import { ListQuery, listOf, repeated, sortBy } from "./list.js";
import { defineRoute } from "./route.js";

const OrgParams = z.object({ orgId: z.uuid() });
const MemberParams = OrgParams.extend({ memberId: z.uuid() });

/** Lower-case ASCII letters and digits in dash-separated words, at most 48 characters (OQ-069). */
export const ORGANIZATION_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const OrganizationSlug = z.string().max(48).regex(ORGANIZATION_SLUG_PATTERN);

export const Organization = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  /** Known key: `time_zone`, the reports' IANA time zone, absent meaning UTC (OQ-180, OQ-183). */
  settings: z.record(z.string(), z.unknown()),
  created_at: z.iso.datetime({ offset: true }),
  version: z.number().int().positive(),
});
export type Organization = z.infer<typeof Organization>;

/** `slug` absent → derived from the name, with a random suffix if taken; given and taken → `409 slug_taken` (OQ-078). */
export const CreateOrganizationBody = z.object({
  name: z.string().trim().min(1).max(100),
  slug: OrganizationSlug.optional(),
});
export type CreateOrganizationBody = z.infer<typeof CreateOrganizationBody>;

/** A time zone name the runtime knows (IANA, or `UTC`); the reports job reads it the same way (OQ-180). */
export function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

export const TimeZone = z.string().trim().min(1).max(64).refine(isTimeZone, { message: "Unknown time zone" });

/**
 * Keys merged into `settings`; a key left out keeps its value, `null` removes it (OQ-183). `time_zone` absent
 * means UTC.
 */
export const OrganizationSettingsPatch = z.strictObject({ time_zone: TimeZone.nullable().optional() });
export type OrganizationSettingsPatch = z.infer<typeof OrganizationSettingsPatch>;

/** Send with `If-Match: <version>` (OQ-069, OQ-183). */
export const UpdateOrganizationBody = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    slug: OrganizationSlug.optional(),
    settings: OrganizationSettingsPatch.optional(),
  })
  .refine((b) => b.name !== undefined || b.slug !== undefined || b.settings?.time_zone !== undefined, {
    message: "Give name, slug or settings",
  });
export type UpdateOrganizationBody = z.infer<typeof UpdateOrganizationBody>;

export const OrganizationMember = z.object({
  /** The membership id, not the user id. */
  id: z.uuid(),
  user: SessionUser,
  role: OrganizationRole,
  status: MembershipStatus,
  joined_at: z.iso.datetime({ offset: true }),
  /** The only active owner: cannot be demoted, suspended or removed (OQ-067). */
  is_last_owner: z.boolean(),
});
export type OrganizationMember = z.infer<typeof OrganizationMember>;

export const MEMBER_SORT_FIELDS = ["name", "role", "joined_at"] as const;

export const ListMembersQuery = ListQuery.extend({
  /** Matches name or e-mail, case-insensitive. */
  q: z.string().trim().min(1).max(100).optional(),
  role: repeated(OrganizationRole).optional(),
  status: repeated(MembershipStatus).optional(),
  sort: sortBy(MEMBER_SORT_FIELDS).default("name"),
});
export type ListMembersQuery = z.infer<typeof ListMembersQuery>;

/** Suspend (`suspended`) or reactivate (`active`) a member, or change their role (OQ-067). */
export const UpdateMemberBody = z
  .object({ role: OrganizationRole.optional(), status: z.enum(["active", "suspended"]).optional() })
  .refine((b) => b.role !== undefined || b.status !== undefined, { message: "Give role or status" });
export type UpdateMemberBody = z.infer<typeof UpdateMemberBody>;

export const createOrganizationRoute = defineRoute({
  method: "POST",
  path: "/api/organizations",
  operationId: "createOrganization",
  summary:
    "Create another organization; the caller becomes its owner; audited (any signed-in user; OQ-055, OQ-078)",
  tag: "organizations",
  auth: "member",
  body: CreateOrganizationBody,
  responses: { 201: Organization },
  errors: ["validation_failed", "unauthorized", "slug_taken"],
});

export const getOrganizationRoute = defineRoute({
  method: "GET",
  path: "/api/organizations/:orgId",
  operationId: "getOrganization",
  summary: "The organization's settings (any active member)",
  tag: "organizations",
  auth: "member",
  params: OrgParams,
  responses: { 200: Organization },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const updateOrganizationRoute = defineRoute({
  method: "PATCH",
  path: "/api/organizations/:orgId",
  operationId: "updateOrganization",
  summary: "Rename the organization, change its slug or its report time zone; needs If-Match (owner, admin)",
  tag: "organizations",
  auth: "member",
  params: OrgParams,
  body: UpdateOrganizationBody,
  responses: { 200: Organization },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "version_conflict", "slug_taken"],
});

export const listMembersRoute = defineRoute({
  method: "GET",
  path: "/api/organizations/:orgId/members",
  operationId: "listMembers",
  summary: "The organization's members, with the total matching the filter (any active member)",
  tag: "organizations",
  auth: "member",
  params: OrgParams,
  query: ListMembersQuery,
  responses: { 200: listOf(OrganizationMember) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const updateMemberRoute = defineRoute({
  method: "PATCH",
  path: "/api/organizations/:orgId/members/:memberId",
  operationId: "updateMember",
  summary: "Change a member's role, or suspend or reactivate them; audited (owner, admin; OQ-067)",
  tag: "organizations",
  auth: "member",
  params: MemberParams,
  body: UpdateMemberBody,
  responses: { 200: OrganizationMember },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "last_owner"],
});

export const removeMemberRoute = defineRoute({
  method: "DELETE",
  path: "/api/organizations/:orgId/members/:memberId",
  operationId: "removeMember",
  summary: "Remove a member and their project memberships; audited (owner, admin; OQ-067, OQ-068)",
  tag: "organizations",
  auth: "member",
  params: MemberParams,
  responses: { 204: z.null() },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "last_owner", "member_in_use"],
});

export const ORGANIZATION_ROUTES = [
  createOrganizationRoute,
  getOrganizationRoute,
  updateOrganizationRoute,
  listMembersRoute,
  updateMemberRoute,
  removeMemberRoute,
] as const;
