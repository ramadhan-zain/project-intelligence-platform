// The tenant-scoped job runner (T-050, FR-9.11, FR-9.12, NFR-10). Every job runs its database work inside
// `withTenant` for the organization it carries; a job without one is refused. Failures are retried with
// exponential backoff (JOB_RETRY); the last failure is stored in `dead_letter_events` with its error.
import { JOB_RETRY } from "@pip/contracts";
import {
  type Database,
  recordDeadLetter,
  recordSyncResult,
  type TenantContext,
  type TenantTransaction,
  withTenant,
} from "@pip/db";
import {
  type Job,
  type JobsOptions,
  type Processor,
  Queue,
  UnrecoverableError,
  Worker,
  type WorkerOptions,
} from "bullmq";
import type { Redis } from "ioredis";
import { isUuid, readTenant, type TenantJobData } from "./job.js";
import { authorize } from "./permissions.js";

export type Log = (entry: Record<string, unknown>) => void;

const jsonLog: Log = (entry) => console.log(JSON.stringify(entry));

/** What a job handler gets: the job, its tenant, the tenant transaction and the shared permission check. */
export interface JobContext<T extends TenantJobData = TenantJobData> {
  job: Job<T>;
  tenant: TenantContext;
  tx: TenantTransaction;
  authorize: typeof authorize;
}

export type JobHandler<T extends TenantJobData = TenantJobData> = (ctx: JobContext<T>) => Promise<unknown>;

/**
 * Runs once a job has failed for good, after its dead letter is stored, in its own tenant transaction (e.g. a
 * failed sync run, OQ-132). Its own failure is logged and does not change the job's outcome.
 */
export type DeadLetterHook<T extends TenantJobData = TenantJobData> = (ctx: {
  job: Job<T>;
  tenant: TenantContext;
  tx: TenantTransaction;
  error: string;
}) => Promise<void>;

/** Options every job is added with unless it says otherwise. */
export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: JOB_RETRY.attempts,
  backoff: { type: "exponential", delay: JOB_RETRY.backoffMs },
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 5000 },
};

/** A producer handle on `name` with the shared retry policy. */
export function createQueue(name: string, connection: Redis): Queue {
  return new Queue(name, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });
}

/** True when BullMQ will not retry the job after this failure. */
function isLastAttempt(job: Job, err: unknown): boolean {
  return err instanceof UnrecoverableError || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.stack ?? `${err.name}: ${err.message}`;
  return String(err);
}

/** The one-line reason a `failed` sync result or sync run carries. */
export function failureReason(err: unknown): string {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return text.slice(0, 1000);
}

async function deadLetter(
  db: Database,
  queue: string,
  job: Job<TenantJobData>,
  tenant: TenantContext,
  err: unknown,
  log: Log,
): Promise<void> {
  const projectId = isUuid(job.data.project_id) ? job.data.project_id : null;
  const entry = {
    queue,
    jobName: job.name,
    jobData: job.data,
    error: errorText(err),
    attempts: job.attemptsMade + 1,
    projectId,
    eventId: projectId && isUuid(job.data.event_id) ? job.data.event_id : null,
  };
  try {
    await withTenant(db, tenant, async (tx) => {
      await recordDeadLetter(tx, entry);
      // The event's sync result says it failed (FR-9.9): one row per event, replaced by a later replay.
      if (entry.projectId && entry.eventId) {
        const event = { id: entry.eventId, projectId: entry.projectId, organizationId: tenant.orgId };
        await recordSyncResult(tx, event, "failed", failureReason(err));
      }
    });
  } catch {
    // A project or event that does not exist (or is not the organization's) must not lose the dead letter:
    // keep it without the references; the job data still names them.
    try {
      await withTenant(db, tenant, (tx) =>
        recordDeadLetter(tx, { ...entry, projectId: null, eventId: null }),
      );
    } catch (storeErr) {
      log({ msg: "dead letter not stored", queue, id: job.id, error: errorText(storeErr) });
      return;
    }
  }
  log({ msg: "job dead-lettered", queue, id: job.id, name: job.name, attempts: entry.attempts });
}

/** The BullMQ processor that runs `handler` for each job in its organization's tenant scope. */
export function tenantProcessor<T extends TenantJobData>(
  db: Database,
  queue: string,
  handler: JobHandler<T>,
  log: Log = jsonLog,
  onDeadLetter?: DeadLetterHook<T>,
): Processor<T> {
  return async (job) => {
    let tenant: TenantContext;
    try {
      tenant = readTenant(job.data);
    } catch (err) {
      log({ msg: "job refused", queue, id: job.id, name: job.name, error: (err as Error).message });
      throw err;
    }
    try {
      return await withTenant(db, tenant, (tx) => handler({ job, tenant, tx, authorize }));
    } catch (err) {
      if (isLastAttempt(job, err)) {
        await deadLetter(db, queue, job, tenant, err, log);
        if (onDeadLetter) {
          try {
            await withTenant(db, tenant, (tx) =>
              onDeadLetter({ job, tenant, tx, error: failureReason(err) }),
            );
          } catch (hookErr) {
            log({ msg: "dead letter hook failed", queue, id: job.id, error: errorText(hookErr) });
          }
        }
      }
      throw err;
    }
  };
}

export interface QueueWorkerOptions<T extends TenantJobData> {
  db: Database;
  connection: Redis;
  queue: string;
  handler: JobHandler<T>;
  /** Runs after a job is dead-lettered (see `DeadLetterHook`). */
  onDeadLetter?: DeadLetterHook<T>;
  concurrency?: number;
  log?: Log;
  /** How a dead worker's job is taken back (BullMQ stalled jobs); defaults: 30 s lock, checked every 30 s. */
  stall?: Pick<WorkerOptions, "lockDuration" | "stalledInterval" | "maxStalledCount">;
}

/** A BullMQ worker on `queue` running `handler` through the tenant-scoped processor. */
export function startQueueWorker<T extends TenantJobData>(opts: QueueWorkerOptions<T>): Worker<T> {
  const log = opts.log ?? jsonLog;
  return new Worker<T>(
    opts.queue,
    tenantProcessor(opts.db, opts.queue, opts.handler, log, opts.onDeadLetter),
    {
      connection: opts.connection,
      concurrency: opts.concurrency ?? 1,
      ...opts.stall,
    },
  );
}
