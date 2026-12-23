import { QUEUES } from "@pip/contracts";
import { createDatabase } from "@pip/db";
import { Redis } from "ioredis";
import { retentionConfig, startRetention } from "./jobs/retention.js";
import { releaseVersion } from "./lib/version.js";
import { handleEventJob } from "./processors/events.js";
import { JobRefusedError, startQueueWorker } from "./runtime/index.js";
import { createSyncJobHandler, recordFailedSync } from "./sync/job.js";

const connection = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: null,
});
const { db, sql } = createDatabase();

// Each `events` job applies one stored event in its organization's tenant scope (T-051).
const events = startQueueWorker({ db, connection, queue: QUEUES.events, handler: handleEventJob });
// Each `sync` job reads a repository through its provider's reader (T-052, T-054, OQ-126). The GitHub reader comes
// with T-040; until then a sync job is refused, dead-lettered and kept as a failed run (OQ-132).
const sync = startQueueWorker({
  db,
  connection,
  queue: QUEUES.sync,
  handler: createSyncJobHandler(({ provider }) => {
    throw new JobRefusedError(`job refused: no repository reader for provider ${provider}`);
  }),
  onDeadLetter: recordFailedSync,
});

// Daily retention (T-056, OQ-023, OQ-135); a bad period in the environment stops the worker at start.
const retention = await startRetention(db, connection, retentionConfig());

console.log(
  JSON.stringify({
    msg: "worker started",
    version: releaseVersion(),
    queues: [QUEUES.events, QUEUES.sync, QUEUES.maintenance],
  }),
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await Promise.all([events.close(), sync.close(), retention.close()]);
    connection.disconnect();
    await sql.end({ timeout: 5 });
    process.exit(0);
  });
}
