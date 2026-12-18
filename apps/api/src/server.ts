import { type HealthResponse, healthRoute, RELEASE_VERSION_HEADER } from "@pip/contracts";
import Fastify, { type FastifyInstance } from "fastify";
import { type AuthDeps, registerAuthRoutes } from "./auth/routes.js";
import { HttpError, installErrorHandlers } from "./errors.js";
import { releaseVersion } from "./lib/version.js";
import { registerAuditRoutes } from "./routes/audit.js";
import { registerOrganizationRoutes } from "./routes/organizations.js";
import { registerProjectRoutes } from "./routes/projects.js";
import { registerRepositoryRoutes } from "./routes/repositories.js";
import { registerRoute } from "./routes.js";
import { registerStreamRoutes, type StreamDeps } from "./sse/stream.js";

export { type AuthConfig, authConfigFromEnv, SESSION_COOKIE } from "./auth/config.js";
export type { AuthDeps } from "./auth/routes.js";
export { HttpError } from "./errors.js";
export { CaptureMailer, type Mailer, type MailMessage, mailerFromEnv } from "./mail/index.js";
export type { Principal } from "./principal.js";
export { registerRoute } from "./routes.js";

export type DependencyCheck = () => Promise<boolean>;

export interface ServerDeps {
  /** Named dependency checks reported by /health, e.g. { postgres, redis }. */
  checks: Record<string, DependencyCheck>;
  logger?: boolean;
  /** Sign-up, sign-in and sessions; without it every `member` route answers 401. */
  auth?: AuthDeps;
  /** The SSE stream of project changes (T-038); needs `auth`. */
  realtime?: Omit<StreamDeps, "db">;
}

const HEALTH_CACHE_MS = 2_000;

export function buildServer(deps: ServerDeps): FastifyInstance {
  const app = Fastify({ logger: deps.logger ?? false });
  const version = releaseVersion();
  let cached: { at: number; body: HealthResponse } | undefined;
  installErrorHandlers(app);
  app.decorateRequest("principal", null);
  app.decorate("authenticate", async () => {
    throw new HttpError("unauthorized", "Sign in to continue");
  });
  if (deps.auth) {
    registerAuthRoutes(app, deps.auth);
    registerOrganizationRoutes(app, { db: deps.auth.db });
    registerProjectRoutes(app, { db: deps.auth.db });
    registerRepositoryRoutes(app, { db: deps.auth.db });
    registerAuditRoutes(app, { db: deps.auth.db });
    if (deps.realtime) registerStreamRoutes(app, { db: deps.auth.db, ...deps.realtime });
  }

  // Per-dependency status, cached briefly so probes cannot overload the database (Gate 7, T-112).
  registerRoute(app, healthRoute, async ({ reply }) => {
    if (!cached || Date.now() - cached.at > HEALTH_CACHE_MS) {
      const entries = await Promise.all(
        Object.entries(deps.checks).map(
          async ([name, check]) => [name, (await check()) ? "up" : "down"] as const,
        ),
      );
      const dependencies = Object.fromEntries(entries);
      const allUp = entries.every(([, s]) => s === "up");
      cached = {
        at: Date.now(),
        body: { status: allUp ? "ok" : "down", service: "api", version, dependencies },
      };
    }
    reply.header(RELEASE_VERSION_HEADER, version);
    reply.code(cached.body.status === "ok" ? 200 : 503);
    return cached.body;
  });

  return app;
}
