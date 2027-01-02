import type { Keyring } from "@pip/db";
import Fastify, { type FastifyInstance } from "fastify";
import { type AuthDeps, registerAuthRoutes } from "./auth/routes.js";
import { HttpError, installErrorHandlers } from "./errors.js";
import { releaseVersion } from "./lib/version.js";
import { registerActivityRoutes } from "./routes/activity.js";
import { registerAuditRoutes } from "./routes/audit.js";
import { registerChangeRequestRoutes } from "./routes/change-requests.js";
import { registerConflictRoutes } from "./routes/conflicts.js";
import { registerContextRoutes } from "./routes/context.js";
import { registerDesignReferenceRoutes } from "./routes/design-references.js";
import { registerDocumentationSourceRoutes } from "./routes/documentation-sources.js";
import { registerDocumentRoutes } from "./routes/documents.js";
import { type DependencyCheck, registerHealthRoute } from "./routes/health.js";
import { registerImplementationSummaryRoutes } from "./routes/implementation-summaries.js";
import { type IntegrationEventDeps, registerIntegrationEventRoutes } from "./routes/integration-events.js";
import { type EnqueueSync, registerIntegrationHealthRoutes } from "./routes/integration-health.js";
import { registerManagementRoutes } from "./routes/management.js";
import { registerNotificationRoutes } from "./routes/notifications.js";
import { registerOrganizationRoutes } from "./routes/organizations.js";
import { registerPlanningRoutes } from "./routes/planning.js";
import { registerProjectRoutes } from "./routes/projects.js";
import { registerQaResultRoutes } from "./routes/qa-results.js";
import { registerReportRoutes } from "./routes/reports.js";
import { registerRepositoryRoutes } from "./routes/repositories.js";
import { registerRequirementRoutes } from "./routes/requirements.js";
import { registerShareRoutes } from "./routes/shares.js";
import { registerTaskLinkRoutes } from "./routes/task-links.js";
import { registerTaskTrackerRoutes } from "./routes/task-trackers.js";
import { registerTaskRoutes } from "./routes/tasks.js";
import { registerTokenRoutes } from "./routes/tokens.js";
import { registerTraceabilityRoutes } from "./routes/traceability.js";
import { type GithubWebhookDeps, registerGithubWebhookRoutes } from "./routes/webhooks-github.js";
import { type GitlabWebhookDeps, registerGitlabWebhookRoutes } from "./routes/webhooks-gitlab.js";
import { registerTrackerWebhookRoutes, type TrackerWebhookDeps } from "./routes/webhooks-trackers.js";
import { registerStreamRoutes, type StreamDeps } from "./sse/stream.js";

export { authenticateApiToken } from "./auth/api-tokens.js";
export { type AuthConfig, authConfigFromEnv, SESSION_COOKIE } from "./auth/config.js";
export type { AuthDeps } from "./auth/routes.js";
export { HttpError } from "./errors.js";
export { CaptureMailer, type Mailer, type MailMessage, mailerFromEnv } from "./mail/index.js";
export type { Principal } from "./principal.js";
export { createEventsQueue, createSyncQueue } from "./queue.js";
export type { DependencyCheck } from "./routes/health.js";
export type { EnqueueEvents, EventJob, IntegrationEventDeps } from "./routes/integration-events.js";
export type { EnqueueSync, SyncJob } from "./routes/integration-health.js";
export type { GithubWebhookDeps, GithubWebhookResult } from "./routes/webhooks-github.js";
export type { GitlabWebhookDeps, GitlabWebhookResult } from "./routes/webhooks-gitlab.js";
export type { TrackerWebhookDeps, TrackerWebhookResult } from "./routes/webhooks-trackers.js";
export { registerRoute } from "./routes.js";

export interface ServerDeps {
  /** Named dependency checks reported by /health, e.g. { postgres, redis }. */
  checks: Record<string, DependencyCheck>;
  logger?: boolean;
  /** Sign-up, sign-in and sessions; without it every `member` route answers 401. */
  auth?: AuthDeps;
  /** The SSE stream of project changes (T-038); needs `auth`. */
  realtime?: Omit<StreamDeps, "db">;
  /** Event intake `POST /api/integrations/events` (T-037); authenticates integration tokens, not sessions. */
  intake?: IntegrationEventDeps;
  /** Adds full resync jobs to the `sync` queue (T-054); without it a resync request answers 503. */
  enqueueSync?: EnqueueSync;
  /** GitHub App webhooks `POST /api/webhooks/github` (T-040); registered only with the webhook secret. */
  githubWebhooks?: GithubWebhookDeps;
  /** GitLab webhooks `POST /api/webhooks/gitlab` (T-095); registered only with the webhook secret token. */
  gitlabWebhooks?: GitlabWebhookDeps;
  /** Linear and Jira webhooks `POST /api/webhooks/{linear,jira}/:projectId` (T-128); needs the keyring. */
  trackerWebhooks?: TrackerWebhookDeps;
  /** Encrypts external documentation source tokens (T-097); from SECRETS_ENCRYPTION_KEY. */
  keyring?: Keyring;
}

export function buildServer(deps: ServerDeps): FastifyInstance {
  const app = Fastify({ logger: deps.logger ?? false });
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
    registerIntegrationHealthRoutes(app, { db: deps.auth.db, enqueueSync: deps.enqueueSync });
    registerTaskRoutes(app, { db: deps.auth.db });
    registerTaskLinkRoutes(app, { db: deps.auth.db });
    registerImplementationSummaryRoutes(app, { db: deps.auth.db });
    registerDocumentRoutes(app, { db: deps.auth.db });
    registerRequirementRoutes(app, { db: deps.auth.db });
    registerTraceabilityRoutes(app, { db: deps.auth.db });
    registerChangeRequestRoutes(app, { db: deps.auth.db });
    registerDesignReferenceRoutes(app, { db: deps.auth.db });
    registerQaResultRoutes(app, { db: deps.auth.db });
    registerPlanningRoutes(app, { db: deps.auth.db });
    registerManagementRoutes(app, { db: deps.auth.db });
    registerReportRoutes(app, { db: deps.auth.db });
    registerShareRoutes(app, { db: deps.auth.db });
    registerNotificationRoutes(app, { db: deps.auth.db });
    registerDocumentationSourceRoutes(app, {
      db: deps.auth.db,
      ...(deps.keyring ? { keyring: deps.keyring } : {}),
    });
    registerTaskTrackerRoutes(app, {
      db: deps.auth.db,
      ...(deps.keyring ? { keyring: deps.keyring } : {}),
    });
    registerActivityRoutes(app, { db: deps.auth.db });
    registerConflictRoutes(app, { db: deps.auth.db });
    registerAuditRoutes(app, { db: deps.auth.db });
    registerTokenRoutes(app, { db: deps.auth.db });
    registerContextRoutes(app, { db: deps.auth.db });
    if (deps.realtime) registerStreamRoutes(app, { db: deps.auth.db, ...deps.realtime });
  }

  if (deps.intake) registerIntegrationEventRoutes(app, deps.intake);
  if (deps.githubWebhooks) registerGithubWebhookRoutes(app, deps.githubWebhooks);
  if (deps.gitlabWebhooks) registerGitlabWebhookRoutes(app, deps.gitlabWebhooks);
  if (deps.trackerWebhooks) registerTrackerWebhookRoutes(app, deps.trackerWebhooks);

  registerHealthRoute(app, { checks: deps.checks, version: releaseVersion() });

  return app;
}
