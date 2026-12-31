// Linear and Jira webhooks (T-128, FR-13.1, FR-3.16, NFR-9; OQ-189): `POST /api/webhooks/linear/:projectId` and
// `POST /api/webhooks/jira/:projectId`. The project's tracker holds the signing secret a manager pasted; a delivery
// whose HMAC of the raw body does not match it, or a project with no secret set, is refused alike (`401`) and queues
// nothing. A signed issue delivery queues one incremental sync per repository of the project whose last sync found
// that tracker as its task source (`configuration.task_source`), as the GitHub `issues` webhook does (OQ-174); the
// job id names the delivery, so a redelivery queues nothing new. The sync reads the issues; the payload is not
// consumed. Answers 202 for anything signed, so the tracker does not retry it.
import { createHash } from "node:crypto";
import {
  type Database,
  findTaskTrackerWebhook,
  type Keyring,
  listTrackerIntegrations,
  type TaskTrackerProvider,
  withTenant,
} from "@pip/db";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { verifyJiraSignature, verifyLinearSignature } from "../providers/trackers/signature.js";
import type { EnqueueSync, SyncJob } from "./integration-health.js";
import { queueSyncs, rawBodyScope } from "./webhook-intake.js";

export interface TrackerWebhookDeps {
  db: Database;
  /** Decrypts the signing secrets (SECRETS_ENCRYPTION_KEY). */
  keyring: Keyring;
  enqueueSync?: EnqueueSync;
  /** Milliseconds since the epoch; tests move it. */
  now?: () => number;
}

export interface TrackerWebhookResult {
  delivery: string;
  /** `ignored`: signed, but not about an issue, or no repository reads this tracker. */
  result: "queued" | "ignored";
  reason?: string;
  /** Incremental syncs asked for, one per repository reading the tracker. */
  queued: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DELIVERY = /^[0-9A-Za-z-]{1,100}$/;
/** Linear asks receivers to refuse a delivery whose signed `webhookTimestamp` is more than a minute off. */
const LINEAR_MAX_AGE_MS = 60_000;

function refuse(reply: FastifyReply, status: number, error: string, message: string) {
  return reply.code(status).send({ error, message });
}

const header = (req: FastifyRequest, name: string) => {
  const value = req.headers[name];
  return typeof value === "string" ? value : undefined;
};

/** What a provider's delivery says, once its signature is checked: its id, and whether it is about an issue. */
type Delivery = { kind: "issue"; delivery: string } | { kind: "ignored"; delivery: string; reason: string };

interface Provider {
  name: TaskTrackerProvider;
  signatureHeader: string;
  verify: (body: Buffer, header: string | undefined, secret: string) => boolean;
  /** `stale`: a Linear delivery outside its time window; null: no delivery id. */
  read: (
    req: FastifyRequest,
    raw: Buffer,
    body: Record<string, unknown>,
    now: number,
  ) => Delivery | "stale" | null;
}

const PROVIDERS: Provider[] = [
  {
    name: "linear",
    signatureHeader: "linear-signature",
    verify: verifyLinearSignature,
    read: (req, _raw, body, now) => {
      const sent = body.webhookTimestamp;
      if (typeof sent !== "number" || Math.abs(now - sent) > LINEAR_MAX_AGE_MS) return "stale";
      const delivery = header(req, "linear-delivery");
      if (!delivery || !DELIVERY.test(delivery)) return null;
      return body.type === "Issue"
        ? { kind: "issue", delivery }
        : { kind: "ignored", delivery, reason: `not an issue: ${String(body.type)}` };
    },
  },
  {
    name: "jira",
    signatureHeader: "x-hub-signature",
    verify: verifyJiraSignature,
    read: (req, raw, body) => {
      // Jira Cloud names each delivery, the same on a retry; without it the body is the delivery.
      const named = header(req, "x-atlassian-webhook-identifier");
      const delivery = named && DELIVERY.test(named) ? named : createHash("sha256").update(raw).digest("hex");
      const event = body.webhookEvent;
      return typeof event === "string" && event.startsWith("jira:issue_")
        ? { kind: "issue", delivery }
        : { kind: "ignored", delivery, reason: `not an issue event: ${String(event)}` };
    },
  },
];

export function registerTrackerWebhookRoutes(app: FastifyInstance, deps: TrackerWebhookDeps): void {
  const { db, keyring } = deps;
  const now = deps.now ?? Date.now;

  app.register(async (scope) => {
    // The raw bytes are what the tracker signed: no parser may touch them before the signature is checked (NFR-9).
    rawBodyScope(scope);

    for (const provider of PROVIDERS) {
      const unsigned = `Missing or invalid ${provider.name === "linear" ? "Linear-Signature" : "X-Hub-Signature"}`;
      scope.post<{ Params: { projectId: string } }>(
        `/api/webhooks/${provider.name}/:projectId`,
        async (req, reply) => {
          const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
          const { projectId } = req.params;
          // An unknown project and one with no secret are refused like a wrong signature: nothing is told apart.
          const found = UUID.test(projectId)
            ? await findTaskTrackerWebhook(db, keyring, projectId, provider.name)
            : null;
          if (!found || !provider.verify(raw, header(req, provider.signatureHeader), found.secret.reveal())) {
            return refuse(reply, 401, "unauthorized", unsigned);
          }
          let body: Record<string, unknown>;
          try {
            const parsed: unknown = JSON.parse(raw.toString("utf8"));
            if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
              throw new Error("not an object");
            body = parsed as Record<string, unknown>;
          } catch {
            return refuse(reply, 400, "bad_request", "The body is not a JSON object");
          }
          const read = provider.read(req, raw, body, now());
          if (read === "stale") {
            return refuse(reply, 401, "unauthorized", "webhookTimestamp is more than a minute off");
          }
          if (read === null) return refuse(reply, 400, "bad_request", "Linear-Delivery is required");

          const result: TrackerWebhookResult = { delivery: read.delivery, result: "ignored", queued: 0 };
          reply.code(202);
          if (read.kind === "ignored") return { ...result, reason: read.reason };
          const tenant = { orgId: found.organizationId, userId: null };
          const integrations = await withTenant(db, tenant, (tx) =>
            listTrackerIntegrations(tx, projectId, provider.name),
          );
          if (integrations.length === 0) {
            return { ...result, reason: `no connected repository reads its tasks from ${provider.name}` };
          }
          const jobs: { id: string; data: SyncJob }[] = integrations.map((integrationId) => ({
            id: `${provider.name}-${integrationId}-${read.delivery}`,
            data: {
              organization_id: found.organizationId,
              project_id: projectId,
              kind: "incremental",
              integration_id: integrationId,
            },
          }));
          await queueSyncs(deps, jobs, req.log, `${provider.name} sync not queued`);
          return { ...result, result: "queued", queued: jobs.length };
        },
      );
    }
  });
}
