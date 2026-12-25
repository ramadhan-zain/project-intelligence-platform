// GitHub App webhooks (T-040, FR-4.1–FR-4.3, NFR-9; github-integration.md): `POST /api/webhooks/github`. The
// signature is checked on the raw body before it is parsed; a delivery is mapped to platform events
// (providers/github/mapping.ts), stored once per organization that registered the repository (the per-event
// external id is derived from `X-GitHub-Delivery`, so a redelivery is a duplicate) and enqueued. Installation
// events connect and disconnect repositories (audited) and queue the initial sync. Answers 202 for anything
// signed, also when nothing in it is consumed, so GitHub does not retry it (OQ-138).
import {
  connectGithubIntegration,
  type Database,
  disconnectGithubIntegration,
  findGithubRepositories,
  listUnqueuedEvents,
  markEventsEnqueued,
  type ProjectEvent,
  recordEvents,
  withTenant,
} from "@pip/db";
import type { FastifyInstance, FastifyReply } from "fastify";
import {
  type InstallationChange,
  invalidPayloads,
  type MappedEvent,
  mapGithubDelivery,
} from "../providers/github/mapping.js";
import { verifyGithubSignature } from "../providers/github/signature.js";
import type { EnqueueEvents } from "./integration-events.js";
import type { EnqueueSync, SyncJob } from "./integration-health.js";

export const GITHUB_SOURCE_NAME = "github";

export interface GithubWebhookDeps {
  db: Database;
  /** `GITHUB_WEBHOOK_SECRET`: the App's webhook secret. */
  secret: string;
  enqueue: EnqueueEvents;
  /** Queues the initial sync of a newly connected repository; without it the sync is left to a manual resync. */
  enqueueSync?: EnqueueSync;
}

export interface GithubWebhookResult {
  delivery: string;
  event: string;
  /** `ignored`: signed and valid, but nothing in it is consumed (or no organization registered the repository). */
  result: "stored" | "ignored";
  reason?: string;
  /** Events stored now, over every organization. */
  stored: number;
  /** Events this delivery had stored already (a redelivery). */
  duplicates: number;
  connected?: number;
  disconnected?: number;
}

const DELIVERY = /^[0-9A-Za-z-]{1,100}$/;

function refuse(reply: FastifyReply, status: number, error: string, message: string) {
  return reply.code(status).send({ error, message });
}

export function registerGithubWebhookRoutes(app: FastifyInstance, deps: GithubWebhookDeps): void {
  const { db, secret } = deps;

  /** Stores `events` for every active GitHub integration of `repository` and enqueues them (OQ-119 order). */
  async function storeEvents(
    repository: string,
    events: MappedEvent[],
    rawBody: Buffer,
    log: FastifyInstance["log"],
  ) {
    const matches = (await findGithubRepositories(db, repository)).filter(
      (m) => m.integrationId !== null && m.integrationStatus !== "paused",
    );
    let stored = 0;
    let duplicates = 0;
    const incremental: { id: string; data: SyncJob }[] = [];
    for (const m of matches) {
      const integrationId = m.integrationId as string;
      const tenant = { orgId: m.organizationId, userId: null };
      const toQueue = await withTenant(db, tenant, async (tx) => {
        const recorded = await recordEvents(
          tx,
          events.map((e) => ({
            organizationId: m.organizationId,
            projectId: m.projectId,
            repositoryId: m.repositoryId,
            integrationId,
            eventType: e.eventType,
            schemaVersion: 1,
            sourceType: "git_provider",
            sourceName: GITHUB_SOURCE_NAME,
            adapterVersion: null,
            entityType: e.entityType,
            entityExternalId: e.entityExternalId,
            externalEventId: e.externalEventId,
            occurredAt: new Date(e.occurredAt),
            sequence: null,
            payload: e.payload,
            rawText: rawBody,
          })),
        );
        stored += recorded.stored.length;
        duplicates += recorded.duplicates.length;
        const keys = recorded.duplicates.map((externalEventId) => ({
          sourceName: GITHUB_SOURCE_NAME,
          externalEventId,
        }));
        const unqueued = await listUnqueuedEvents(tx, integrationId, keys);
        return [
          ...new Map(
            [...recorded.stored, ...unqueued].map((e): [string, ProjectEvent] => [e.id, e]),
          ).values(),
        ];
      });
      // A push to the default branch syncs what it changed (T-053, FR-3.16): hybrid and push integrations only,
      // once connected (a pending one has its initial sync queued). The job id names the pushed head.
      const push = events.find((e) => e.eventType === "git.push");
      const after = push?.payload.after;
      if (
        push &&
        push.entityExternalId === m.defaultBranch &&
        (m.syncMode === "hybrid" || m.syncMode === "push") &&
        (m.integrationStatus === "active" || m.integrationStatus === "error") &&
        typeof after === "string"
      ) {
        incremental.push({
          id: `incremental-${integrationId}-${after}`,
          data: {
            organization_id: m.organizationId,
            project_id: m.projectId,
            kind: "incremental",
            integration_id: integrationId,
          },
        });
      }
      if (toQueue.length === 0) continue;
      try {
        await deps.enqueue(
          toQueue.map((e) => ({
            organization_id: e.organizationId,
            project_id: e.projectId,
            event_id: e.id,
          })),
        );
        await withTenant(db, tenant, (tx) =>
          markEventsEnqueued(
            tx,
            toQueue.map((e) => e.id),
          ),
        );
      } catch (err) {
        log.warn({ err, events: toQueue.length }, "github events stored but not marked enqueued");
      }
    }
    if (incremental.length > 0) {
      try {
        if (!deps.enqueueSync) throw new Error("no sync queue");
        await deps.enqueueSync(incremental);
      } catch (err) {
        // The consistency pull catches up within its period (OQ-017).
        log.warn({ err, jobs: incremental.length }, "incremental sync not queued");
      }
    }
    return { matched: matches.length, stored, duplicates };
  }

  /** Connects every repository the App gained and disconnects every one it lost, in each registering organization. */
  async function applyInstallation(
    change: InstallationChange,
    delivery: string,
    log: FastifyInstance["log"],
  ) {
    let connected = 0;
    let disconnected = 0;
    const jobs: { id: string; data: SyncJob }[] = [];
    for (const repo of change.added) {
      for (const m of await findGithubRepositories(db, repo.fullName)) {
        const result = await withTenant(db, { orgId: m.organizationId, userId: null }, (tx) =>
          connectGithubIntegration(
            tx,
            { projectId: m.projectId, repositoryId: m.repositoryId },
            { installationId: change.installationId, githubRepositoryId: repo.id, account: change.account },
          ),
        );
        if (!result.created) continue;
        connected++;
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
    }
    for (const repo of change.removed) {
      for (const m of await findGithubRepositories(db, repo.fullName)) {
        if (!m.integrationId) continue;
        const integrationId = m.integrationId;
        const done = await withTenant(db, { orgId: m.organizationId, userId: null }, (tx) =>
          disconnectGithubIntegration(tx, integrationId),
        );
        if (done) disconnected++;
      }
    }
    // The integration is stored either way: a queue failure leaves the sync to a manual resync (FR-3.17).
    if (jobs.length > 0) {
      try {
        if (!deps.enqueueSync) throw new Error("no sync queue");
        await deps.enqueueSync(jobs);
      } catch (err) {
        log.warn({ err, jobs: jobs.length }, "initial sync not queued");
      }
    }
    return { connected, disconnected };
  }

  app.register(async (scope) => {
    // The raw bytes are what GitHub signed: no parser may touch them before the signature is checked (NFR-9).
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: 25 * 1024 * 1024 }, (_req, body, done) =>
      done(null, body),
    );

    scope.post("/api/webhooks/github", async (req, reply) => {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!verifyGithubSignature(raw, req.headers["x-hub-signature-256"] as string | undefined, secret)) {
        return refuse(reply, 401, "unauthorized", "Missing or invalid X-Hub-Signature-256");
      }
      const event = req.headers["x-github-event"];
      const delivery = req.headers["x-github-delivery"];
      if (typeof event !== "string" || typeof delivery !== "string" || !DELIVERY.test(delivery)) {
        return refuse(reply, 400, "bad_request", "X-GitHub-Event and X-GitHub-Delivery are required");
      }
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) {
        return refuse(reply, 400, "bad_request", "Set the App's webhook content type to application/json");
      }
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        return refuse(reply, 400, "bad_request", "The body is not valid JSON");
      }

      const result: GithubWebhookResult = { delivery, event, result: "ignored", stored: 0, duplicates: 0 };
      const mapped = mapGithubDelivery(event, delivery, body);
      if (mapped.kind === "ignored") {
        reply.code(202);
        return { ...result, reason: mapped.reason };
      }
      if (mapped.kind === "installation") {
        const { connected, disconnected } = await applyInstallation(mapped.change, delivery, req.log);
        reply.code(202);
        return {
          ...result,
          result: connected + disconnected > 0 ? "stored" : "ignored",
          ...(connected + disconnected === 0 ? { reason: "no registered repository changed" } : {}),
          connected,
          disconnected,
        };
      }

      const invalid = invalidPayloads(mapped.events);
      for (const { event: e, problem } of invalid) {
        req.log.warn({ delivery, event_type: e.eventType, problem }, "github event dropped: payload invalid");
      }
      const valid = mapped.events.filter((e) => !invalid.some((i) => i.event === e));
      const { matched, stored, duplicates } =
        valid.length > 0
          ? await storeEvents(mapped.repository, valid, raw, req.log)
          : { matched: 0, stored: 0, duplicates: 0 };
      reply.code(202);
      return {
        ...result,
        result: matched > 0 ? "stored" : "ignored",
        ...(matched === 0 ? { reason: "no connected integration for the repository" } : {}),
        stored,
        duplicates,
      };
    });
  });
}
