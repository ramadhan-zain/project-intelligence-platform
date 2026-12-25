// The hybrid consistency pull (T-053, FR-3.8, OQ-017, OQ-139): every 6 hours each organization's `pull` and `hybrid`
// integrations get an incremental sync job, so a change webhooks missed is applied within one period. The job ids
// carry the period, so a pass repeated within it queues nothing twice. One organization failing is logged and the
// pass goes on; the pass then throws so the maintenance job is retried.
import { JOB_RETRY, QUEUES } from "@pip/contracts";
import { type Database, listScheduledIntegrations, maintenanceOrganizationIds, withTenant } from "@pip/db";
import { Queue } from "bullmq";
import type { Redis } from "ioredis";
import type { Log } from "../runtime/index.js";
import type { SyncJobData } from "./job.js";

/** Every 6 hours, on the hour, UTC (OQ-017). */
export const CONSISTENCY_SCHEDULE = { pattern: "0 */6 * * *", tz: "UTC" } as const;
export const CONSISTENCY_JOB = "consistency-pull";
const PERIOD_MS = 6 * 3_600_000;

export type EnqueueSyncJobs = (
  jobs: { id: string; data: SyncJobData & { project_id: string } }[],
) => Promise<void>;

export interface ConsistencyReport {
  organizations: number;
  queued: number;
  failed: string[];
}

/** Queues one incremental sync per scheduled integration of every organization (or of `organizationIds`). */
export async function runConsistencyPulls(
  db: Database,
  enqueue: EnqueueSyncJobs,
  options: { now?: Date; log?: Log; organizationIds?: string[] } = {},
): Promise<ConsistencyReport> {
  const { now = new Date(), log = (e) => console.log(JSON.stringify(e)) } = options;
  const period = new Date(Math.floor(now.getTime() / PERIOD_MS) * PERIOD_MS)
    .toISOString()
    .replace(/[:.]/g, "-");
  const report: ConsistencyReport = { organizations: 0, queued: 0, failed: [] };
  for (const orgId of options.organizationIds ?? (await maintenanceOrganizationIds(db))) {
    report.organizations += 1;
    try {
      const integrations = await withTenant(db, { orgId, userId: null }, (tx) =>
        listScheduledIntegrations(tx),
      );
      if (integrations.length === 0) continue;
      await enqueue(
        integrations.map((i) => ({
          id: `scheduled-${i.integrationId}-${period}`,
          data: {
            organization_id: orgId,
            project_id: i.projectId,
            kind: "incremental",
            integration_id: i.integrationId,
          },
        })),
      );
      report.queued += integrations.length;
    } catch (err) {
      report.failed.push(orgId);
      log({ msg: "consistency pull failed", organization_id: orgId, error: (err as Error).message });
    }
  }
  log({ msg: "consistency pull queued", ...report, failed: report.failed.length });
  if (report.failed.length > 0)
    throw new Error(`consistency pull failed for ${report.failed.length} organization(s)`);
  return report;
}

/** The `sync` queue's producer with the worker's retry policy (FR-9.11). */
export function syncQueueProducer(connection: Redis): { queue: Queue; enqueue: EnqueueSyncJobs } {
  const queue = new Queue(QUEUES.sync, {
    connection,
    defaultJobOptions: {
      attempts: JOB_RETRY.attempts,
      backoff: { type: "exponential", delay: JOB_RETRY.backoffMs },
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 5000 },
    },
  });
  const enqueue: EnqueueSyncJobs = async (jobs) => {
    await queue.addBulk(jobs.map(({ id, data }) => ({ name: "sync", data, opts: { jobId: id } })));
  };
  return { queue, enqueue };
}
