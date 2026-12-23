import { QUEUES } from "@pip/contracts";
import { createDatabase } from "@pip/db";
import { Redis } from "ioredis";
import { releaseVersion } from "./lib/version.js";
import { handleEventJob } from "./processors/events.js";
import { JobRefusedError, startQueueWorker } from "./runtime/index.js";
import { createSyncJobHandler } from "./sync/initial.js";

const connection = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: null,
});
const { db, sql } = createDatabase();

// Each `events` job applies one stored event in its organization's tenant scope (T-051).
const events = startQueueWorker({ db, connection, queue: QUEUES.events, handler: handleEventJob });
// Each `sync` job reads a repository through its provider's reader (T-052, OQ-126). The GitHub reader comes with
// T-040; until then a sync job is refused and dead-lettered.
const sync = startQueueWorker({
  db,
  connection,
  queue: QUEUES.sync,
  handler: createSyncJobHandler(({ provider }) => {
    throw new JobRefusedError(`job refused: no repository reader for provider ${provider}`);
  }),
});

console.log(
  JSON.stringify({ msg: "worker started", version: releaseVersion(), queues: [QUEUES.events, QUEUES.sync] }),
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await Promise.all([events.close(), sync.close()]);
    connection.disconnect();
    await sql.end({ timeout: 5 });
    process.exit(0);
  });
}
