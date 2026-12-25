// Auth routes (T-030, T-119, FR-1.2): sign-up, sign-in (password, GitHub), sign-out, session (R-01), password
// reset, and the invitation routes (R-02). Error shape, cookie and rate limit: OQ-057, OQ-058. API tokens for
// agents: api-tokens.ts (T-062).
import {
  forgotPasswordRoute,
  getSessionRoute,
  githubSignInRoute,
  resetPasswordRoute,
  type SessionResponse,
  signInRoute,
  signOutRoute,
  signUpRoute,
} from "@pip/contracts";
import { type Database, listMemberships, signUpWithInvitation, signUpWithOrganization } from "@pip/db";
import { APIError } from "better-auth/api";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { HttpError } from "../errors.js";
import { CaptureMailer, type Mailer } from "../mail/index.js";
import type { Authenticate, Principal } from "../principal.js";
import { registerRoute } from "../routes.js";
import { withApiTokens } from "./api-tokens.js";
import { type BetterAuth, createBetterAuth } from "./better-auth.js";
import type { AuthConfig } from "./config.js";
import { invitationNotFound, registerInvitationRoutes, toInvitationHttpError } from "./invitations.js";
import { createRateLimit } from "./rate-limit.js";

export interface AuthDeps {
  db: Database;
  config: AuthConfig;
  /** Invitation and password-reset e-mails (OQ-056). Default: a capture transport. */
  mailer?: Mailer;
}

/** Fastify's request headers as fetch `Headers`, for Better Auth's server API. */
function toHeaders(req: FastifyRequest): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v);
  }
  return headers;
}

function forwardCookies(reply: FastifyReply, headers: Headers): void {
  const cookies = headers.getSetCookie();
  if (cookies.length) reply.header("set-cookie", cookies);
}

async function sessionResponse(db: Database, user: Principal["user"]): Promise<SessionResponse> {
  const memberships = await listMemberships(db, user.id);
  return {
    user: { id: user.id, name: user.name, email: user.email, image: user.image ?? null },
    memberships: memberships as SessionResponse["memberships"],
  };
}

/** Resolves the session cookie to a principal, refreshing the cookie when Better Auth extends the session. */
export function createAuthenticator(auth: BetterAuth): Authenticate {
  return async (req, reply) => {
    const { headers, response } = await auth.api.getSession({ headers: toHeaders(req), returnHeaders: true });
    if (!response) throw new HttpError("unauthorized", "Sign in to continue");
    forwardCookies(reply, headers);
    const { user, session } = response;
    return {
      type: "user",
      userId: user.id,
      sessionId: session.id,
      token: null,
      user: { id: user.id, name: user.name, email: user.email, image: user.image ?? null },
    };
  };
}

export function registerAuthRoutes(
  app: FastifyInstance,
  { db, config, mailer = new CaptureMailer() }: AuthDeps,
): void {
  const auth = createBetterAuth(db, config, mailer);
  const rateLimit = createRateLimit(db, config.rateLimit);
  app.authenticate = withApiTokens(db, createAuthenticator(auth));

  /** Password sign-in through Better Auth; sets the session cookie on `reply`. */
  async function signIn(req: FastifyRequest, reply: FastifyReply, email: string, password: string) {
    try {
      const { headers, response } = await auth.api.signInEmail({
        body: { email, password, rememberMe: true },
        headers: toHeaders(req),
        returnHeaders: true,
      });
      forwardCookies(reply, headers);
      return response.user;
    } catch (err) {
      if (err instanceof APIError && err.statusCode === 401) {
        throw new HttpError("invalid_credentials", "Wrong e-mail or password");
      }
      throw err;
    }
  }

  registerRoute(app, signUpRoute, async ({ body, req, reply }) => {
    await rateLimit(req, reply, "sign-up");
    const passwordHash = await (await auth.$context).password.hash(body.password);
    try {
      if (body.invitation_token !== undefined) {
        // Joins the inviting organization and creates none (OQ-055).
        const joined = await signUpWithInvitation(db, {
          name: body.name,
          email: body.email,
          passwordHash,
          invitationToken: body.invitation_token,
        });
        if (!joined) throw invitationNotFound();
      } else if (body.organization_name !== undefined) {
        await signUpWithOrganization(db, {
          name: body.name,
          email: body.email,
          passwordHash,
          organizationName: body.organization_name,
        });
      }
    } catch (err) {
      throw toInvitationHttpError(err);
    }
    const user = await signIn(req, reply, body.email, body.password);
    reply.code(201);
    return sessionResponse(db, { ...user, image: user.image ?? null });
  });

  registerRoute(app, signInRoute, async ({ body, req, reply }) => {
    await rateLimit(req, reply, "sign-in");
    const user = await signIn(req, reply, body.email, body.password);
    return sessionResponse(db, { ...user, image: user.image ?? null });
  });

  registerRoute(app, githubSignInRoute, async ({ body, req, reply }) => {
    await rateLimit(req, reply, "sign-in-github");
    if (!config.github) throw new HttpError("not_found", "GitHub sign-in is not configured");
    const { headers, response } = await auth.api.signInSocial({
      body: {
        provider: "github",
        callbackURL: `${config.publicUrl}${body.callback_path ?? "/"}`,
        errorCallbackURL: `${config.publicUrl}${body.error_path ?? "/sign-in"}`,
        requestSignUp: body.organization_name !== undefined,
        additionalData: body.organization_name ? { organization_name: body.organization_name } : undefined,
        disableRedirect: true,
      },
      headers: toHeaders(req),
      returnHeaders: true,
    });
    forwardCookies(reply, headers);
    if (!response.url) throw new Error("GitHub sign-in returned no URL");
    return { url: response.url };
  });

  registerRoute(app, signOutRoute, async ({ req, reply }) => {
    const { headers } = await auth.api.signOut({ headers: toHeaders(req), returnHeaders: true });
    forwardCookies(reply, headers);
    reply.code(204);
    return null;
  });

  registerRoute(app, getSessionRoute, async ({ req }) => {
    if (!req.principal) throw new HttpError("unauthorized", "Sign in to continue");
    return sessionResponse(db, req.principal.user);
  });

  // Always 204, so the answer never tells whether an account exists (OQ-065).
  registerRoute(app, forgotPasswordRoute, async ({ body, req, reply }) => {
    await rateLimit(req, reply, "password-forgot");
    await auth.api.requestPasswordReset({ body: { email: body.email.toLowerCase() } });
    reply.code(204);
    return null;
  });

  registerRoute(app, resetPasswordRoute, async ({ body, req, reply }) => {
    await rateLimit(req, reply, "password-reset");
    try {
      await auth.api.resetPassword({ body: { token: body.token, newPassword: body.password } });
    } catch (err) {
      if (err instanceof APIError && err.statusCode === 400) {
        throw new HttpError("validation_failed", "This reset link is invalid, used or expired", {
          issues: [{ field: "body.token", message: "invalid, used or expired" }],
        });
      }
      throw err;
    }
    reply.code(204);
    return null;
  });

  registerInvitationRoutes(app, {
    db,
    config,
    mailer,
    rateLimit,
    session: (user) => sessionResponse(db, user),
  });

  // GitHub's OAuth redirect lands here; Better Auth answers with a redirect to the web app.
  app.get("/api/auth/callback/:provider", async (req, reply) => {
    const url = new URL(req.url, config.publicUrl);
    const res = await auth.handler(new Request(url, { method: "GET", headers: toHeaders(req) }));
    reply.code(res.status);
    for (const [name, value] of res.headers) {
      if (name !== "set-cookie") reply.header(name, value);
    }
    forwardCookies(reply, res.headers);
    return reply.send(Buffer.from(await res.arrayBuffer()));
  });
}
