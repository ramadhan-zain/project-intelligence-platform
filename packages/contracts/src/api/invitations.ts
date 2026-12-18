// Organization invitations (T-119, FR-1.2, R-02, OQ-028, OQ-055, OQ-061–OQ-064). Admin routes are under the
// organization; public routes take the token from the e-mailed link. The token is shown once, in `link`.
import { z } from "zod";
import { InvitationStatus, OrganizationRole } from "../enums.js";
import { SessionResponse } from "./auth.js";
import { listOf, repeated } from "./list.js";
import { defineRoute } from "./route.js";

const OrgParams = z.object({ orgId: z.uuid() });
const InvitationParams = OrgParams.extend({ invitationId: z.uuid() });
/** The token from the e-mailed link. */
const TokenParams = z.object({ token: z.string().min(1).max(200) });

const Inviter = z.object({ name: z.string() }).nullable();

export const Invitation = z.object({
  id: z.uuid(),
  email: z.string(),
  role: OrganizationRole,
  /** `expired` when a pending invitation is past `expires_at` (OQ-061). */
  state: InvitationStatus,
  invited_by: Inviter,
  sent_at: z.iso.datetime({ offset: true }),
  expires_at: z.iso.datetime({ offset: true }),
});
export type Invitation = z.infer<typeof Invitation>;

/** A new or resent invitation and its link, shown this once: only the token's hash is stored. */
export const IssuedInvitation = Invitation.extend({ link: z.url() });
export type IssuedInvitation = z.infer<typeof IssuedInvitation>;

export const CreateInvitationBody = z.object({
  email: z.email().max(254),
  /** An admin invites admin or member; only an owner invites an owner (OQ-062). */
  role: OrganizationRole,
});
export type CreateInvitationBody = z.infer<typeof CreateInvitationBody>;

export const ListInvitationsQuery = z.object({ state: repeated(InvitationStatus).optional() });
export type ListInvitationsQuery = z.infer<typeof ListInvitationsQuery>;

/** What the holder of a link sees before answering (S-03). */
export const InvitationPreview = z.object({
  organization: z.object({ name: z.string() }),
  invited_by: Inviter,
  email: z.string(),
  role: OrganizationRole,
  state: InvitationStatus,
  expires_at: z.iso.datetime({ offset: true }),
});
export type InvitationPreview = z.infer<typeof InvitationPreview>;

export const createInvitationRoute = defineRoute({
  method: "POST",
  path: "/api/organizations/:orgId/invitations",
  operationId: "createInvitation",
  summary: "Invite an e-mail to the organization; e-mails the link and returns it once (owner, admin)",
  tag: "invitations",
  auth: "member",
  params: OrgParams,
  body: CreateInvitationBody,
  responses: { 201: IssuedInvitation },
  errors: [
    "validation_failed",
    "unauthorized",
    "forbidden",
    "not_found",
    "already_member",
    "invitation_exists",
  ],
});

export const listInvitationsRoute = defineRoute({
  method: "GET",
  path: "/api/organizations/:orgId/invitations",
  operationId: "listInvitations",
  summary: "The organization's invitations, newest first, at most 100 (owner, admin)",
  tag: "invitations",
  auth: "member",
  params: OrgParams,
  query: ListInvitationsQuery,
  responses: { 200: listOf(Invitation) },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const resendInvitationRoute = defineRoute({
  method: "POST",
  path: "/api/organizations/:orgId/invitations/:invitationId/resend",
  operationId: "resendInvitation",
  summary: "New link and expiry for a pending invitation; the previous link stops working (owner, admin)",
  tag: "invitations",
  auth: "member",
  params: InvitationParams,
  responses: { 200: IssuedInvitation },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "invitation_unavailable"],
});

export const revokeInvitationRoute = defineRoute({
  method: "DELETE",
  path: "/api/organizations/:orgId/invitations/:invitationId",
  operationId: "revokeInvitation",
  summary: "Revoke a pending invitation; its link stops working (owner, admin)",
  tag: "invitations",
  auth: "member",
  params: InvitationParams,
  responses: { 204: z.null() },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "invitation_unavailable"],
});

export const getInvitationRoute = defineRoute({
  method: "GET",
  path: "/api/invitations/:token",
  operationId: "getInvitation",
  summary: "What an invitation link offers, in any state (S-03)",
  tag: "invitations",
  auth: "none",
  params: TokenParams,
  responses: { 200: InvitationPreview },
  errors: ["validation_failed", "not_found", "rate_limited"],
});

export const acceptInvitationRoute = defineRoute({
  method: "POST",
  path: "/api/invitations/:token/accept",
  operationId: "acceptInvitation",
  summary: "Join the inviting organization as the signed-in user, whose e-mail must be the invited one",
  tag: "invitations",
  auth: "member",
  params: TokenParams,
  responses: { 200: SessionResponse },
  errors: [
    "validation_failed",
    "unauthorized",
    "not_found",
    "email_mismatch",
    "already_member",
    "invitation_unavailable",
    "rate_limited",
  ],
});

export const declineInvitationRoute = defineRoute({
  method: "POST",
  path: "/api/invitations/:token/decline",
  operationId: "declineInvitation",
  summary: "Decline an invitation; its link stops working",
  tag: "invitations",
  auth: "none",
  params: TokenParams,
  responses: { 204: z.null() },
  errors: ["validation_failed", "not_found", "invitation_unavailable", "rate_limited"],
});

export const INVITATION_ROUTES = [
  createInvitationRoute,
  listInvitationsRoute,
  resendInvitationRoute,
  revokeInvitationRoute,
  getInvitationRoute,
  acceptInvitationRoute,
  declineInvitationRoute,
] as const;
