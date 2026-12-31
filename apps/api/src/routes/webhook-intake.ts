// What every Git provider's webhook route does with the events a delivery maps to (FR-4.3, FR-4.10, OQ-119): store
// them once per organization that connected the repository, enqueue them, and queue the incremental sync a push to
// the default branch asks for (T-053). Provider-neutral: the routes (webhooks-github.ts, webhooks-gitlab.ts) verify,
// map and find the repositories; this stores.
import {
  type Database,
  listUnqueuedEvents,
  markEventsEnqueued,
  type ProjectEvent,
  type ProviderRepositoryMatch,
  recordEvents,
  withTenant,
} from "@pip/db";
import type { FastifyInstance } from "fastify";
import type { MappedEvent } from "../providers/mapped-event.js";
import type { EnqueueEvents } from "./integration-events.js";
import type { EnqueueSync, SyncJob } from "./integration-health.js";

export interface WebhookIntakeDeps {
  db: Database;
  enqueue: EnqueueEvents;
  enqueueSync?: EnqueueSync;
}

/** Stores `events` for every connected, not paused integration among `matches` and enqueues them. */
export async function storeProviderEvents(
  deps: WebhookIntakeDeps,
  sourceName: string,
  allMatches: ProviderRepositoryMatch[],
  events: MappedEvent[],
  rawBody: Buffer,
  log: FastifyInstance["log"],
): Promise<{ matched: number; stored: number; duplicates: number }> {
  const { db } = deps;
  const matches = allMatches.filter((m) => m.integrationId !== null && m.integrationStatus !== "paused");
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
          sourceName,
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
      const keys = recorded.duplicates.map((externalEventId) => ({ sourceName, externalEventId }));
      const unqueued = await listUnqueuedEvents(tx, integrationId, keys);
      return [
        ...new Map([...recorded.stored, ...unqueued].map((e): [string, ProjectEvent] => [e.id, e])).values(),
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
        toQueue.map((e) => ({ organization_id: e.organizationId, project_id: e.projectId, event_id: e.id })),
      );
      await withTenant(db, tenant, (tx) =>
        markEventsEnqueued(
          tx,
          toQueue.map((e) => e.id),
        ),
      );
    } catch (err) {
      log.warn({ err, events: toQueue.length, source: sourceName }, "events stored but not marked enqueued");
    }
  }
  await queueSyncs(deps, incremental, log, "incremental sync not queued");
  return { matched: matches.length, stored, duplicates };
}

/** Queues sync jobs; a queue failure is logged and left to the consistency pull or a manual resync (OQ-017). */
export async function queueSyncs(
  deps: Pick<WebhookIntakeDeps, "enqueueSync">,
  jobs: { id: string; data: SyncJob }[],
  log: FastifyInstance["log"],
  message: string,
): Promise<void> {
  if (jobs.length === 0) return;
  try {
    if (!deps.enqueueSync) throw new Error("no sync queue");
    await deps.enqueueSync(jobs);
  } catch (err) {
    log.warn({ err, jobs: jobs.length }, message);
  }
}

/** A raw-body JSON webhook scope: the bytes are what the provider signed, so no parser touches them first. */
export function rawBodyScope(scope: FastifyInstance): void {
  scope.removeAllContentTypeParsers();
  scope.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: 25 * 1024 * 1024 }, (_req, body, done) =>
    done(null, body),
  );
}
