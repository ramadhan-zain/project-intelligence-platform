// GitLab webhooks (T-095, FR-4.10, FR-4.3, NFR-9; OQ-173): `POST /api/webhooks/gitlab`. The secret token is checked
// before the body is parsed; a delivery is mapped to the same platform events as its GitHub equivalent
// (providers/gitlab/mapping.ts) and stored through the provider-neutral intake (webhook-intake.ts). GitLab has no
// App installation: the first verified delivery for a registered GitLab repository connects it (its `gitlab`
// integration, audited) and queues the initial sync. Answers 202 for anything verified, also when nothing in it
// is consumed, so GitLab does not retry or disable the hook.
import { connectProviderIntegration, findProviderRepositories, withTenant } from "@pip/db";
import type { FastifyInstance, FastifyReply } from "fastify";
import { mapGitlabDelivery } from "../providers/gitlab/mapping.js";
import { verifyGitlabToken } from "../providers/gitlab/token.js";
import { invalidPayloads } from "../providers/mapped-event.js";
import type { SyncJob } from "./integration-health.js";
import { queueSyncs, rawBodyScope, storeProviderEvents, type WebhookIntakeDeps } from "./webhook-intake.js";

export const GITLAB_SOURCE_NAME = "gitlab";

export interface GitlabWebhookDeps extends WebhookIntakeDeps {
  /** `GITLAB_WEBHOOK_SECRET`: the secret token set on the project's (or group's) webhook. */
  secret: string;
}

export interface GitlabWebhookResult {
  delivery: string;
  event: string;
  result: "stored" | "ignored";
  reason?: string;
  stored: number;
  duplicates: number;
  connected?: number;
}

const DELIVERY = /^[0-9A-Za-z-]{1,100}$/;

function refuse(reply: FastifyReply, status: number, error: string, message: string) {
  return reply.code(status).send({ error, message });
}

/** The delivery id: `Idempotency-Key` stays the same when GitLab retries; older GitLab sends only the event UUID. */
function deliveryOf(headers: Record<string, unknown>): string | null {
  for (const name of ["idempotency-key", "x-gitlab-event-uuid", "x-gitlab-webhook-uuid"]) {
    const value = headers[name];
    if (typeof value === "string" && DELIVERY.test(value)) return value;
  }
  return null;
}

export function registerGitlabWebhookRoutes(app: FastifyInstance, deps: GitlabWebhookDeps): void {
  const { db, secret } = deps;

  /** Connects every registering organization's repository that has no GitLab integration yet. */
  async function connectNew(
    repository: string,
    projectId: number | null,
    delivery: string,
    log: FastifyInstance["log"],
  ) {
    const jobs: { id: string; data: SyncJob }[] = [];
    for (const m of await findProviderRepositories(db, "gitlab", repository)) {
      if (m.integrationId !== null) continue;
      const result = await withTenant(db, { orgId: m.organizationId, userId: null }, (tx) =>
        connectProviderIntegration(
          tx,
          { projectId: m.projectId, repositoryId: m.repositoryId },
          "gitlab",
          { gitlab: { project_id: projectId } },
          { gitlab_project_id: projectId },
        ),
      );
      if (!result.created) continue;
      jobs.push({
        id: `initial-${result.integrationId}-${delivery}`,
        data: {
          organization_id: m.organizationId,
          project_id: m.projectId,
          kind: "initial",
          integration_id: result.integrationId,
        },
      });
    }
    await queueSyncs(deps, jobs, log, "initial sync not queued");
    return jobs.length;
  }

  app.register(async (scope) => {
    // The token is checked before any parser touches the body (NFR-9).
    rawBodyScope(scope);

    scope.post("/api/webhooks/gitlab", async (req, reply) => {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!verifyGitlabToken(req.headers["x-gitlab-token"] as string | undefined, secret)) {
        return refuse(reply, 401, "unauthorized", "Missing or invalid X-Gitlab-Token");
      }
      const event = req.headers["x-gitlab-event"];
      const delivery = deliveryOf(req.headers);
      if (typeof event !== "string" || !delivery) {
        return refuse(
          reply,
          400,
          "bad_request",
          "X-Gitlab-Event and Idempotency-Key or X-Gitlab-Event-UUID are required",
        );
      }
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) {
        return refuse(reply, 400, "bad_request", "The body must be application/json");
      }
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        return refuse(reply, 400, "bad_request", "The body is not valid JSON");
      }

      const result: GitlabWebhookResult = { delivery, event, result: "ignored", stored: 0, duplicates: 0 };
      const mapped = mapGitlabDelivery(event, delivery, body);
      reply.code(202);
      if (mapped.kind === "ignored") return { ...result, reason: mapped.reason };

      const connected = await connectNew(mapped.repository, mapped.projectId, delivery, req.log);
      const invalid = invalidPayloads(mapped.events);
      for (const { event: e, problem } of invalid) {
        req.log.warn({ delivery, event_type: e.eventType, problem }, "gitlab event dropped: payload invalid");
      }
      const valid = mapped.events.filter((e) => !invalid.some((i) => i.event === e));
      const { matched, stored, duplicates } =
        valid.length > 0
          ? await storeProviderEvents(
              deps,
              GITLAB_SOURCE_NAME,
              await findProviderRepositories(db, "gitlab", mapped.repository),
              valid,
              raw,
              req.log,
            )
          : { matched: 0, stored: 0, duplicates: 0 };
      return {
        ...result,
        result: matched > 0 ? "stored" : "ignored",
        ...(matched === 0 ? { reason: "no connected integration for the repository" } : {}),
        stored,
        duplicates,
        ...(connected > 0 ? { connected } : {}),
      };
    });
  });
}
