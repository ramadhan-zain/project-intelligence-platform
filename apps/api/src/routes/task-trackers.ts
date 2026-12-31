// Linear and Jira credentials of a project (T-124, FR-13.1; OQ-188): owners, admins and the project's managers list,
// set and remove them. The token is encrypted with SECRETS_ENCRYPTION_KEY and never answered; without the key setting
// is `503`. A repository whose `.project-sync.yaml` names `tasks.source: linear` or `jira` is read with them. They also
// set and remove the tracker's webhook signing secret (T-128, OQ-189), encrypted the same way and never answered.
import {
  listTaskTrackersRoute,
  removeTaskTrackerRoute,
  removeTaskTrackerWebhookRoute,
  setTaskTrackerRoute,
  setTaskTrackerWebhookRoute,
  type TaskTracker as TaskTrackerBody,
} from "@pip/contracts";
import {
  type Database,
  type Keyring,
  listTaskTrackers,
  removeTaskTracker,
  removeTaskTrackerWebhook,
  setTaskTracker,
  setTaskTrackerWebhook,
  type TaskTracker,
  withTenant,
} from "@pip/db";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { requireProject } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";

export interface TaskTrackerDeps {
  db: Database;
  /** Encrypts tracker tokens; absent without SECRETS_ENCRYPTION_KEY. */
  keyring?: Keyring;
}

const MANAGE_REFUSAL = "Only owners, admins and the project's managers manage task trackers";

const toBody = (t: TaskTracker): TaskTrackerBody => ({
  project_id: t.projectId,
  provider: t.provider,
  site: t.site,
  email: t.email,
  updated_at: t.updatedAt.toISOString(),
  webhook_secret_set_at: t.webhookSecretSetAt?.toISOString() ?? null,
});

export function registerTaskTrackerRoutes(app: FastifyInstance, { db, keyring }: TaskTrackerDeps) {
  registerRoute(app, listTaskTrackersRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    const items = await withTenant(db, { orgId, userId: principal.userId }, (tx) =>
      listTaskTrackers(tx, params.projectId),
    );
    return { items: items.map(toBody) };
  });

  registerRoute(app, setTaskTrackerRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    const jira = "site" in body ? body : null;
    if ((params.provider === "jira") !== (jira !== null)) {
      throw new HttpError("validation_failed", "Invalid body", {
        issues: [
          params.provider === "jira"
            ? { field: "body.site", message: "Jira needs site, email and token" }
            : { field: "body", message: "Linear takes only token" },
        ],
      });
    }
    if (!keyring)
      throw new HttpError(
        "unavailable",
        "Tracker tokens cannot be stored: SECRETS_ENCRYPTION_KEY is not set",
      );
    const tracker = await withTenant(db, { orgId, userId: principal.userId }, (tx) =>
      setTaskTracker(tx, keyring, {
        projectId: params.projectId,
        provider: params.provider,
        site: jira?.site ?? null,
        email: jira?.email ?? null,
        token: body.token,
      }),
    );
    return toBody(tracker);
  });

  registerRoute(app, removeTaskTrackerRoute, async ({ params, req, reply }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    const removed = await withTenant(db, { orgId, userId: principal.userId }, (tx) =>
      removeTaskTracker(tx, params.projectId, params.provider),
    );
    if (!removed) throw new HttpError("not_found", "Task tracker not found");
    reply.code(204);
    return null;
  });

  registerRoute(app, setTaskTrackerWebhookRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    if (!keyring)
      throw new HttpError(
        "unavailable",
        "Webhook secrets cannot be stored: SECRETS_ENCRYPTION_KEY is not set",
      );
    const tracker = await withTenant(db, { orgId, userId: principal.userId }, (tx) =>
      setTaskTrackerWebhook(tx, keyring, {
        projectId: params.projectId,
        provider: params.provider,
        secret: body.secret,
      }),
    );
    if (!tracker) throw new HttpError("not_found", "Set the tracker's credentials first");
    return toBody(tracker);
  });

  registerRoute(app, removeTaskTrackerWebhookRoute, async ({ params, req, reply }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    const removed = await withTenant(db, { orgId, userId: principal.userId }, (tx) =>
      removeTaskTrackerWebhook(tx, params.projectId, params.provider),
    );
    if (!removed) throw new HttpError("not_found", "No webhook secret is set");
    reply.code(204);
    return null;
  });
}
