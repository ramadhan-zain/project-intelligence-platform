// Sync recovery (T-055, FR-3.20, AC-7, OQ-144): every 5 minutes each organization's stored events that never got a
// sync result go back to the `events` queue: those intake could not enqueue (Redis down, OQ-119) and those whose
// job Redis lost. The job id is the event id, so an event whose job still waits or runs gets no second job, and
// the processor applies an event once whatever the queue does (AC-6). Integrations whose initial sync job was lost
// (still `pending`, no run) get it again. A sync job interrupted mid-run leaves nothing (one transaction) and is
// retried by the queue when its lock lapses (BullMQ stalled jobs). One organization failing is logged, the pass
// goes on, then throws so the maintenance job is retried.
import { JOB_RETRY, QUEUES } from "@pip/contracts";
import {
  type Database,
  listStalledInitialSyncs,
  listUnprocessedEvents,
  maintenanceOrganizationIds,
  markEventsEnqueued,
  withTenant,
} from "@pip/db";
import { Queue } from "bullmq";
import type { Redis } from "ioredis";
import type { EventJobData } from "../processors/events.js";
import type { Log } from "../runtime/index.js";
import type { EnqueueSyncJobs } from "./schedule.js";

/** Every 5 minutes (OQ-144). */
export const RECOVERY_SCHEDULE = { pattern: "*/5 * * * *", tz: "UTC" } as const;
export const RECOVERY_JOB = "sync-recovery";

export const RECOVERY_DEFAULTS = {
  /** An event intake has not enqueued for this long is pending enqueue. */
  unqueuedAfterMs: 60_000,
  /** A queued event with no result for this long has lost its job. */
  queuedAfterMs: 15 * 60_000,
  /** A `pending` integration with no run for this long has lost its initial sync. */
  initialAfterMs: 60 * 60_000,
  /** How far back a pass looks; older events were seen by earlier passes. */
  lookBackMs: 7 * 86_400_000,
  /** Events re-enqueued per organization and pass; the rest wait for the next pass. */
  batch: 1000,
} as const;

export type EnqueueEventJobs = (jobs: EventJobData[]) => Promise<void>;

export interface RecoveryReport {
  organizations: number;
  /** Events handed back to the queue: never enqueued, or whose job was lost. */
  events: { pending_enqueue: number; lost: number };
  initial_syncs: number;
  failed: string[];
}

export interface RecoveryOptions {
  now?: Date;
  log?: Log;
  organizationIds?: string[];
  thresholds?: Partial<typeof RECOVERY_DEFAULTS>;
}

/** One recovery pass over every organization (or `organizationIds`). */
export async function runRecovery(
  db: Database,
  enqueue: { events: EnqueueEventJobs; sync: EnqueueSyncJobs },
  options: RecoveryOptions = {},
): Promise<RecoveryReport> {
  const { now = new Date(), log = (e) => console.log(JSON.stringify(e)) } = options;
  const t = { ...RECOVERY_DEFAULTS, ...options.thresholds };
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const hour = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000)
    .toISOString()
    .replace(/[:.]/g, "-");
  const report: RecoveryReport = {
    organizations: 0,
    events: { pending_enqueue: 0, lost: 0 },
    initial_syncs: 0,
    failed: [],
  };

  for (const orgId of options.organizationIds ?? (await maintenanceOrganizationIds(db))) {
    report.organizations += 1;
    const tenant = { orgId, userId: null };
    try {
      const { events, stalled } = await withTenant(db, tenant, async (tx) => ({
        events: await listUnprocessedEvents(tx, {
          since: ago(t.lookBackMs),
          unqueuedBefore: ago(t.unqueuedAfterMs),
          queuedBefore: ago(t.queuedAfterMs),
          limit: t.batch,
        }),
        stalled: await listStalledInitialSyncs(tx, ago(t.initialAfterMs)),
      }));
      if (events.length > 0) {
        await enqueue.events(
          events.map((e) => ({ organization_id: e.organizationId, project_id: e.projectId, event_id: e.id })),
        );
        // Marked once the queue has them; a pass that fails before this finds them again.
        await withTenant(db, tenant, (tx) =>
          markEventsEnqueued(
            tx,
            events.map((e) => e.id),
          ),
        );
        const pending = events.filter((e) => e.enqueuedAt === null).length;
        report.events.pending_enqueue += pending;
        report.events.lost += events.length - pending;
      }
      if (stalled.length > 0) {
        // One job per integration and hour: a pass repeated within the hour queues nothing twice.
        await enqueue.sync(
          stalled.map((s) => ({
            id: `recovery-initial-${s.integrationId}-${hour}`,
            data: {
              organization_id: orgId,
              project_id: s.projectId,
              kind: "initial",
              integration_id: s.integrationId,
            },
          })),
        );
        report.initial_syncs += stalled.length;
      }
    } catch (err) {
      report.failed.push(orgId);
      log({ msg: "sync recovery failed", organization_id: orgId, error: (err as Error).message });
    }
  }
  if (
    report.events.pending_enqueue + report.events.lost + report.initial_syncs > 0 ||
    report.failed.length > 0
  ) {
    log({ msg: "sync recovery queued", ...report, failed: report.failed.length });
  }
  if (report.failed.length > 0)
    throw new Error(`sync recovery failed for ${report.failed.length} organization(s)`);
  return report;
}

/** The `events` queue's producer with the worker's retry policy; the job id is the event id (OQ-119). */
export function eventQueueProducer(connection: Redis): { queue: Queue; enqueue: EnqueueEventJobs } {
  const queue = new Queue(QUEUES.events, {
    connection,
    defaultJobOptions: {
      attempts: JOB_RETRY.attempts,
      backoff: { type: "exponential", delay: JOB_RETRY.backoffMs },
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 5000 },
    },
  });
  const enqueue: EnqueueEventJobs = async (jobs) => {
    await queue.addBulk(jobs.map((data) => ({ name: "event", data, opts: { jobId: data.event_id } })));
  };
  return { queue, enqueue };
}
