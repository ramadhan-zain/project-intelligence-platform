// Authentication routes (T-030, T-119, FR-1.2, OQ-002, OQ-055, OQ-057–OQ-060, OQ-065, OQ-066). Contract
// routes like every other; only GitHub's OAuth callback (`GET /api/auth/callback/github`) is served by the auth
// library itself and answers with redirects, not JSON.
import { z } from "zod";
import { MembershipStatus, OrganizationRole } from "../enums.js";
import { defineRoute } from "./route.js";

const Email = z.email().max(254);
/** Length bounds of a password; the auth library hashes it with scrypt. */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
const Password = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);
const Name = z.string().trim().min(1).max(100);

export const SessionUser = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
  image: z.string().nullable(),
});
export type SessionUser = z.infer<typeof SessionUser>;

export const OrganizationSummary = z.object({ id: z.uuid(), name: z.string(), slug: z.string() });
export type OrganizationSummary = z.infer<typeof OrganizationSummary>;

export const SessionMembership = z.object({
  organization: OrganizationSummary,
  role: OrganizationRole,
  status: MembershipStatus,
});
export type SessionMembership = z.infer<typeof SessionMembership>;

/** The signed-in user and their memberships in every organization (R-01). */
export const SessionResponse = z.object({
  user: SessionUser,
  memberships: z.array(SessionMembership),
});
export type SessionResponse = z.infer<typeof SessionResponse>;

/**
 * Exactly one of `organization_name` (creates that organization, the user its owner) and `invitation_token`
 * (joins the inviting organization, creates none; the e-mail must be the invited one) (OQ-055).
 */
export const SignUpBody = z
  .object({
    name: Name,
    email: Email,
    password: Password,
    organization_name: Name.optional(),
    invitation_token: z.string().min(1).max(200).optional(),
  })
  .superRefine((body, ctx) => {
    if ((body.organization_name === undefined) === (body.invitation_token === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["organization_name"],
        message: "give exactly one of organization_name and invitation_token",
      });
    }
  });
export type SignUpBody = z.infer<typeof SignUpBody>;

export const SignInBody = z.object({ email: Email, password: z.string().min(1).max(PASSWORD_MAX_LENGTH) });
export type SignInBody = z.infer<typeof SignInBody>;

/** Relative path on the web app (`/…`, never `//…`), so a redirect cannot leave the site. */
const WebPath = z
  .string()
  .max(2000)
  .regex(/^\/(?!\/)[^\s\\]*$/, "must be a path on this site");

export const GithubSignInBody = z.object({
  /** Where the browser lands after a successful sign-in. Default `/`. */
  callback_path: WebPath.optional(),
  /** Where it lands on failure, with `?error=<code>` appended. Default `/sign-in`. */
  error_path: WebPath.optional(),
  /** Set to sign up: a GitHub user with no account gets an organization of this name (OQ-059). */
  organization_name: Name.optional(),
});
export type GithubSignInBody = z.infer<typeof GithubSignInBody>;

export const ForgotPasswordBody = z.object({ email: Email });
export type ForgotPasswordBody = z.infer<typeof ForgotPasswordBody>;

export const ResetPasswordBody = z.object({
  /** From the e-mailed link (`/reset-password?token=…`). */
  token: z.string().min(1).max(200),
  password: Password,
});
export type ResetPasswordBody = z.infer<typeof ResetPasswordBody>;

export const GithubSignInResponse = z.object({ url: z.url() });
export type GithubSignInResponse = z.infer<typeof GithubSignInResponse>;

export const signUpRoute = defineRoute({
  method: "POST",
  path: "/api/auth/sign-up",
  operationId: "signUp",
  summary: "Create an account and its organization, or join an organization by invitation; signs in (OQ-055)",
  tag: "auth",
  auth: "none",
  body: SignUpBody,
  responses: { 201: SessionResponse },
  errors: [
    "validation_failed",
    "email_taken",
    "not_found",
    "email_mismatch",
    "invitation_unavailable",
    "rate_limited",
  ],
});

export const signInRoute = defineRoute({
  method: "POST",
  path: "/api/auth/sign-in",
  operationId: "signIn",
  summary: "Sign in with e-mail and password; sets the session cookie",
  tag: "auth",
  auth: "none",
  body: SignInBody,
  responses: { 200: SessionResponse },
  errors: ["validation_failed", "invalid_credentials", "rate_limited"],
});

export const githubSignInRoute = defineRoute({
  method: "POST",
  path: "/api/auth/sign-in/github",
  operationId: "signInWithGithub",
  summary: "Start GitHub sign-in (or sign-up with organization_name); the browser goes to the returned URL",
  tag: "auth",
  auth: "none",
  body: GithubSignInBody,
  responses: { 200: GithubSignInResponse },
  errors: ["validation_failed", "not_found", "rate_limited"],
});

export const signOutRoute = defineRoute({
  method: "POST",
  path: "/api/auth/sign-out",
  operationId: "signOut",
  summary: "Delete the current session and clear the cookie",
  tag: "auth",
  auth: "member",
  responses: { 204: z.null() },
  errors: ["unauthorized"],
});

export const getSessionRoute = defineRoute({
  method: "GET",
  path: "/api/auth/session",
  operationId: "getSession",
  summary: "The signed-in user and their memberships (R-01)",
  tag: "auth",
  auth: "member",
  responses: { 200: SessionResponse },
  errors: ["unauthorized"],
});

export const forgotPasswordRoute = defineRoute({
  method: "POST",
  path: "/api/auth/password/forgot",
  operationId: "forgotPassword",
  summary: "E-mail a one-use password reset link valid 1 hour; answers 204 whether or not the account exists",
  tag: "auth",
  auth: "none",
  body: ForgotPasswordBody,
  responses: { 204: z.null() },
  errors: ["validation_failed", "rate_limited"],
});

export const resetPasswordRoute = defineRoute({
  method: "POST",
  path: "/api/auth/password/reset",
  operationId: "resetPassword",
  summary: "Set a new password with the link's token; signs the user out of every session (OQ-060)",
  tag: "auth",
  auth: "none",
  body: ResetPasswordBody,
  responses: { 204: z.null() },
  errors: ["validation_failed", "rate_limited"],
});

export const AUTH_ROUTES = [
  signUpRoute,
  signInRoute,
  githubSignInRoute,
  signOutRoute,
  getSessionRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
] as const;
