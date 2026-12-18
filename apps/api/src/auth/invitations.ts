// Invitation routes (T-119, FR-1.2, R-02, OQ-028, OQ-055, OQ-061–OQ-064). Admin routes check
// `organization.manage` (T-017) on the caller's current memberships; public routes resolve the link's token.
import {
  acceptInvitationRoute,
  createInvitationRoute,
  declineInvitationRoute,
  getInvitationRoute,
  type Invitation as InvitationBody,
  type IssuedInvitation as IssuedInvitationBody,
  listInvitationsRoute,
  resendInvitationRoute,
  revokeInvitationRoute,
  type SessionResponse,
} from "@pip/contracts";
import {
  AlreadyMemberError,
  acceptInvitation,
  createInvitation,
  type Database,
  declineInvitation,
  EmailMismatchError,
  EmailTakenError,
  type Invitation,
  InvitationExistsError,
  InvitationUnavailableError,
  type IssuedInvitation,
  listInvitations,
  listMemberships,
  previewInvitation,
  resendInvitation,
  revokeInvitation,
  withTenant,
} from "@pip/db";
import { can, type OrganizationRole } from "@pip/domain";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { HttpError } from "../errors.js";
import { invitationMail, type Mailer } from "../mail/index.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";
import type { AuthConfig } from "./config.js";

/** Maps the data layer's invitation and sign-up refusals to API errors; anything else is rethrown. */
export function toInvitationHttpError(err: unknown): unknown {
  if (err instanceof InvitationUnavailableError) {
    return new HttpError("invitation_unavailable", `This invitation is ${err.state}`);
  }
  if (err instanceof EmailMismatchError) {
    return new HttpError("email_mismatch", "This invitation is for another e-mail address");
  }
  if (err instanceof AlreadyMemberError) {
    return new HttpError("already_member", "This e-mail already belongs to a member of the organization");
  }
  if (err instanceof InvitationExistsError) {
    return new HttpError(
      "invitation_exists",
      "A pending invitation for this e-mail exists; resend it instead",
    );
  }
  if (err instanceof EmailTakenError) {
    return new HttpError("email_taken", "An account with this e-mail already exists");
  }
  return err;
}

async function mapErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw toInvitationHttpError(err);
  }
}

export const invitationNotFound = () => new HttpError("not_found", "Invitation not found");

/**
 * The caller's role in `orgId` and its name, if they may manage it. Not an active member → `404 not_found`
 * (no leak); a member without `organization.manage` → `403 forbidden`.
 */
async function requireAdmin(
  db: Database,
  principal: Principal,
  orgId: string,
): Promise<{ role: OrganizationRole; organizationName: string }> {
  const memberships = await listMemberships(db, principal.userId);
  const actor = {
    userId: principal.userId,
    organizations: memberships.map((m) => ({
      organizationId: m.organization.id,
      role: m.role as OrganizationRole,
      status: m.status as "invited" | "active" | "suspended",
    })),
    projects: [],
    shares: [],
  };
  const own = memberships.find((m) => m.organization.id === orgId && m.status === "active");
  if (!own) throw new HttpError("not_found", "Organization not found");
  if (!can(actor, "organization.manage", { organizationId: orgId })) {
    throw new HttpError("forbidden", "Only owners and admins manage invitations");
  }
  return { role: own.role as OrganizationRole, organizationName: own.organization.name };
}

function toBody(invitation: Invitation): InvitationBody {
  return {
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    state: invitation.state,
    invited_by: invitation.invitedBy,
    sent_at: invitation.sentAt.toISOString(),
    expires_at: invitation.expiresAt.toISOString(),
  };
}

export interface InvitationDeps {
  db: Database;
  config: AuthConfig;
  mailer: Mailer;
  rateLimit: (req: FastifyRequest, reply: FastifyReply, route: string) => Promise<void>;
  /** The session body after the signed-in user joined an organization. */
  session: (user: Principal["user"]) => Promise<SessionResponse>;
}

export function registerInvitationRoutes(app: FastifyInstance, deps: InvitationDeps): void {
  const { db, config, mailer, rateLimit } = deps;
  const link = (token: string) => `${config.publicUrl}/invitations/${encodeURIComponent(token)}`;

  /** E-mails the link; a failed send is logged, not fatal: the admin still gets the link (OQ-056). */
  async function deliver(
    req: FastifyRequest,
    organizationName: string,
    issued: IssuedInvitation,
    inviterName: string,
  ): Promise<IssuedInvitationBody> {
    const url = link(issued.token.reveal());
    await mailer
      .send(
        invitationMail({
          to: issued.invitation.email,
          organizationName,
          inviterName,
          role: issued.invitation.role,
          link: url,
          expiresAt: issued.invitation.expiresAt,
        }),
      )
      .catch((err: unknown) => req.log.error({ err }, "invitation e-mail not sent"));
    return { ...toBody(issued.invitation), link: url };
  }

  registerRoute(app, createInvitationRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const { role, organizationName } = await requireAdmin(db, principal, params.orgId);
    if (body.role === "owner" && role !== "owner") {
      throw new HttpError("forbidden", "Only an owner can invite an owner");
    }
    const issued = await mapErrors(() =>
      withTenant(db, { orgId: params.orgId, userId: principal.userId }, (tx) =>
        createInvitation(tx, { email: body.email, role: body.role, invitedBy: principal.userId }),
      ),
    );
    reply.code(201);
    return deliver(req, organizationName, issued, principal.user.name);
  });

  registerRoute(app, listInvitationsRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    await requireAdmin(db, principal, params.orgId);
    const items = await withTenant(db, { orgId: params.orgId, userId: principal.userId }, (tx) =>
      listInvitations(tx, { states: query.state }),
    );
    return { items: items.map(toBody), next_cursor: null };
  });

  registerRoute(app, resendInvitationRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const { organizationName } = await requireAdmin(db, principal, params.orgId);
    const issued = await mapErrors(() =>
      withTenant(db, { orgId: params.orgId, userId: principal.userId }, (tx) =>
        resendInvitation(tx, params.invitationId),
      ),
    );
    if (!issued) throw invitationNotFound();
    return deliver(req, organizationName, issued, principal.user.name);
  });

  registerRoute(app, revokeInvitationRoute, async ({ params, req, reply }) => {
    const principal = req.principal as Principal;
    await requireAdmin(db, principal, params.orgId);
    const revoked = await mapErrors(() =>
      withTenant(db, { orgId: params.orgId, userId: principal.userId }, (tx) =>
        revokeInvitation(tx, params.invitationId),
      ),
    );
    if (!revoked) throw invitationNotFound();
    reply.code(204);
    return null;
  });

  registerRoute(app, getInvitationRoute, async ({ params, req, reply }) => {
    await rateLimit(req, reply, "invitation");
    const preview = await previewInvitation(db, params.token);
    if (!preview) throw invitationNotFound();
    return {
      organization: { name: preview.organization.name },
      invited_by: preview.invitedBy,
      email: preview.email,
      role: preview.role,
      state: preview.state,
      expires_at: preview.expiresAt.toISOString(),
    };
  });

  registerRoute(app, acceptInvitationRoute, async ({ params, req, reply }) => {
    await rateLimit(req, reply, "invitation");
    const principal = req.principal as Principal;
    const joined = await mapErrors(() =>
      acceptInvitation(db, params.token, { id: principal.userId, email: principal.user.email }),
    );
    if (!joined) throw invitationNotFound();
    return deps.session(principal.user);
  });

  registerRoute(app, declineInvitationRoute, async ({ params, req, reply }) => {
    await rateLimit(req, reply, "invitation");
    const declined = await mapErrors(() => declineInvitation(db, params.token));
    if (!declined) throw invitationNotFound();
    reply.code(204);
    return null;
  });
}
