import { QUEUES } from "@pip/contracts";
import { createDatabase } from "@pip/db";
import { Redis } from "ioredis";
import { retentionConfig, startRetention } from "./jobs/retention.js";
import { releaseVersion } from "./lib/version.js";
import { createEventJobHandler } from "./processors/events.js";
import { releaseReaderFrom } from "./processors/git-release.js";
import { githubReaderFromEnv } from "./providers/github/index.js";
import { JobRefusedError, startQueueWorker } from "./runtime/index.js";
import { createSyncJobHandler, recordFailedSync } from "./sync/job.js";
import { eventQueueProducer, RECOVERY_JOB, RECOVERY_SCHEDULE, runRecovery } from "./sync/recovery.js";
import {
  CONSISTENCY_JOB,
  CONSISTENCY_SCHEDULE,
  runConsistencyPulls,
  syncQueueProducer,
} from "./sync/schedule.js";

const connection = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: null,
});
const { db, sql } = createDatabase();

// Each `sync` job reads a repository through its provider's reader (T-052, T-054, OQ-126): GitHub through the App's
// installation token (T-040). Without App credentials only an explicit `GITHUB_API_URL` (the mock) is read; else a
// sync job is refused, dead-lettered and kept as a failed run (OQ-132).
const readerFor = githubReaderFromEnv(process.env);
// Each `events` job applies one stored event in its organization's tenant scope (T-051); a release lists its tag's
// commits through the same reader (T-044).
const events = startQueueWorker({
  db,
  connection,
  queue: QUEUES.events,
  handler: createEventJobHandler(readerFor ? { releaseReader: releaseReaderFrom(readerFor) } : {}),
});
const sync = startQueueWorker({
  db,
  connection,
  queue: QUEUES.sync,
  handler: createSyncJobHandler(
    readerFor ??
      (({ provider }) => {
        throw new JobRefusedError(
          `job refused: no repository reader for provider ${provider} (set GITHUB_APP_ID)`,
        );
      }),
  ),
  onDeadLetter: recordFailedSync,
});

// Daily retention (T-056, OQ-023, OQ-135); a bad period in the environment stops the worker at start. The hybrid
// consistency pull (T-053, OQ-017) queues an incremental sync of every pull and hybrid integration every 6 hours.
// Sync recovery (T-055, OQ-144) hands unprocessed events and lost initial syncs back to the queues every 5 minutes.
const syncProducer = syncQueueProducer(connection);
const eventProducer = eventQueueProducer(connection);
const retention = await startRetention(db, connection, retentionConfig(), [
  {
    name: CONSISTENCY_JOB,
    schedule: CONSISTENCY_SCHEDULE,
    run: () => runConsistencyPulls(db, syncProducer.enqueue),
  },
  {
    name: RECOVERY_JOB,
    schedule: RECOVERY_SCHEDULE,
    run: () => runRecovery(db, { events: eventProducer.enqueue, sync: syncProducer.enqueue }),
  },
]);

console.log(
  JSON.stringify({
    msg: "worker started",
    version: releaseVersion(),
    queues: [QUEUES.events, QUEUES.sync, QUEUES.maintenance],
  }),
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await Promise.all([
      events.close(),
      sync.close(),
      retention.close(),
      syncProducer.queue.close(),
      eventProducer.queue.close(),
    ]);
    connection.disconnect();
    await sql.end({ timeout: 5 });
    process.exit(0);
  });
}
