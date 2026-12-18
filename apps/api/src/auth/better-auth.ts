// Better Auth instance (OQ-002): database sessions, password sign-in and GitHub OAuth. Its own HTTP handler
// serves only the OAuth callback; every other auth route is a contract route that calls `auth.api` (OQ-057).
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, SignUpBody } from "@pip/contracts";
import { accounts, createOrganizationForUser, type Database, sessions, users, verifications } from "@pip/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, getOAuthState } from "better-auth/api";
import { type Mailer, passwordResetMail } from "../mail/index.js";
import {
  type AuthConfig,
  PASSWORD_RESET_EXPIRES_IN_SECONDS,
  SESSION_COOKIE,
  SESSION_EXPIRES_IN_SECONDS,
  SESSION_UPDATE_AGE_SECONDS,
} from "./config.js";

const OrganizationName = SignUpBody.shape.organization_name;

/** The organization name a GitHub sign-up asked for, from the OAuth state (OQ-059). */
async function requestedOrganizationName(): Promise<string | undefined> {
  const state = (await getOAuthState()) as { organization_name?: unknown } | null;
  const parsed = OrganizationName.safeParse(state?.organization_name);
  return parsed.success ? parsed.data : undefined;
}

export function createBetterAuth(db: Database, config: AuthConfig, mailer: Mailer) {
  return betterAuth({
    appName: "Project Intelligence Platform",
    baseURL: config.publicUrl,
    basePath: "/api/auth",
    secret: config.secret,
    trustedOrigins: [config.publicUrl],
    telemetry: { enabled: false },
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user: users, session: sessions, account: accounts, verification: verifications },
      transaction: true,
    }),
    emailAndPassword: {
      enabled: true,
      // Sign-up is POST /api/auth/sign-up: it creates the organization in the same transaction (OQ-055).
      disableSignUp: true,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      // Password reset (OQ-060, OQ-065): one use, 1 hour, signs the user out everywhere.
      resetPasswordTokenExpiresIn: PASSWORD_RESET_EXPIRES_IN_SECONDS,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }) => {
        const link = `${config.publicUrl}/reset-password?token=${encodeURIComponent(token)}`;
        // A failed send must answer like an unknown e-mail, or the response would tell which accounts exist.
        await mailer.send(passwordResetMail(user.email, link)).catch((err: unknown) => {
          console.error("password reset e-mail not sent", err);
        });
      },
    },
    // Only a hash of each verification identifier (reset token, OAuth state) is stored (OQ-065, NFR-8).
    verification: { storeIdentifier: "hashed" },
    socialProviders: config.github
      ? {
          github: {
            clientId: config.github.clientId,
            clientSecret: config.github.clientSecret,
            // A new GitHub user is created only when the request asks to sign up (with an organization name).
            disableImplicitSignUp: true,
          },
        }
      : {},
    account: {
      encryptOAuthTokens: true,
      // Link GitHub to an existing user only on an e-mail GitHub reports as verified, and only when the
      // local e-mail is verified too (Better Auth default), so a pre-registered address cannot be taken over.
      accountLinking: { enabled: true, trustedProviders: [] },
    },
    session: {
      expiresIn: SESSION_EXPIRES_IN_SECONDS,
      updateAge: SESSION_UPDATE_AGE_SECONDS,
      // Every request reads the session row, so sign-out and revocation apply on the next request (NFR-17).
      cookieCache: { enabled: false },
    },
    // Our own limit covers every auth route, including the contract routes Better Auth never sees (OQ-058).
    rateLimit: { enabled: false },
    advanced: {
      cookiePrefix: "pip",
      cookies: { session_token: { name: SESSION_COOKIE } },
      useSecureCookies: config.secureCookies,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", path: "/" },
      database: { generateId: "uuid" },
    },
    databaseHooks: {
      user: {
        create: {
          // Only GitHub sign-up reaches here (password sign-up is ours): it must name an organization.
          before: async (user) => {
            if (!(await requestedOrganizationName())) {
              throw new APIError("FORBIDDEN", { message: "sign-up needs an organization name" });
            }
            return { data: user };
          },
          after: async (user) => {
            const name = await requestedOrganizationName();
            if (name) await createOrganizationForUser(db, user.id, name);
          },
        },
      },
    },
  });
}

export type BetterAuth = ReturnType<typeof createBetterAuth>;
