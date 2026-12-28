// Auth settings read from the environment (T-030, OQ-002, OQ-058).

export interface AuthConfig {
  /** Signs session cookies and encrypts stored OAuth tokens. At least 32 characters. */
  secret: string;
  /** Origin users reach the platform at, e.g. `https://pip.example.com`; the API is under `/api`. */
  publicUrl: string;
  /** `Secure` cookie with the `__Secure-` prefix. On in production. */
  secureCookies: boolean;
  /** GitHub OAuth app; GitHub sign-in is off without it. */
  github?: { clientId: string; clientSecret: string };
  /** Requests per client address and route within one window (OQ-058). */
  rateLimit: { windowSeconds: number; max: number };
}

export const SESSION_COOKIE = "pip_session";
export const SESSION_EXPIRES_IN_SECONDS = 7 * 24 * 60 * 60;
export const SESSION_UPDATE_AGE_SECONDS = 24 * 60 * 60;
/** Lifetime of a password reset link (OQ-060). */
export const PASSWORD_RESET_EXPIRES_IN_SECONDS = 60 * 60;
const DEFAULT_RATE_LIMIT = { windowSeconds: 60, max: 10 };

/** `AUTH_RATE_LIMIT_MAX`: requests per window, default 10 (OQ-058). Only the dev stack raises it, for e2e runs. */
function rateLimitFromEnv(value: string | undefined): AuthConfig["rateLimit"] {
  if (value === undefined || value === "") return DEFAULT_RATE_LIMIT;
  const max = Number(value);
  if (!Number.isInteger(max) || max < 1) throw new Error("AUTH_RATE_LIMIT_MAX must be a whole number ≥ 1");
  return { ...DEFAULT_RATE_LIMIT, max };
}

export function authConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const secret = env.SESSION_SECRET ?? "";
  if (secret.length < 32) throw new Error("SESSION_SECRET must be set, at least 32 characters");
  const publicUrl = env.PUBLIC_URL;
  if (!publicUrl) throw new Error("PUBLIC_URL is not set");
  const github =
    env.GITHUB_OAUTH_CLIENT_ID && env.GITHUB_OAUTH_CLIENT_SECRET
      ? { clientId: env.GITHUB_OAUTH_CLIENT_ID, clientSecret: env.GITHUB_OAUTH_CLIENT_SECRET }
      : undefined;
  return {
    secret,
    publicUrl: new URL(publicUrl).origin,
    secureCookies: env.NODE_ENV === "production",
    github,
    rateLimit: rateLimitFromEnv(env.AUTH_RATE_LIMIT_MAX),
  };
}
