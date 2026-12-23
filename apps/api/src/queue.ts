// The producer side of the `events` queue (ARCHITECTURE.md §4 step 2): the API adds one job per stored event.
import { JOB_RETRY, QUEUES } from "@pip/contracts";
import { Queue } from "bullmq";
import type { Redis } from "ioredis";
import type { EnqueueEvents } from "./routes/integration-events.js";
import type { EnqueueSync } from "./routes/integration-health.js";

const JOB_OPTIONS = {
  attempts: JOB_RETRY.attempts,
  backoff: { type: "exponential", delay: JOB_RETRY.backoffMs },
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 5000 },
} as const;

/**
 * The `events` queue with the worker's retry policy (FR-9.11, apps/worker `DEFAULT_JOB_OPTIONS`) and the
 * `enqueue` the intake uses: each job's id is its event id, so adding an event twice adds one job (OQ-119).
 */
export function createEventsQueue(connection: Redis): { queue: Queue; enqueue: EnqueueEvents } {
  const queue = new Queue(QUEUES.events, { connection, defaultJobOptions: JOB_OPTIONS });
  const enqueue: EnqueueEvents = async (jobs) => {
    await queue.addBulk(jobs.map((data) => ({ name: "event", data, opts: { jobId: data.event_id } })));
  };
  return { queue, enqueue };
}

/** The `sync` queue with the same retry policy, and the `enqueue` a resync request uses (OQ-130). */
export function createSyncQueue(connection: Redis): { queue: Queue; enqueue: EnqueueSync } {
  const queue = new Queue(QUEUES.sync, { connection, defaultJobOptions: JOB_OPTIONS });
  const enqueue: EnqueueSync = async (jobs) => {
    await queue.addBulk(jobs.map(({ id, data }) => ({ name: "sync", data, opts: { jobId: id } })));
  };
  return { queue, enqueue };
}
