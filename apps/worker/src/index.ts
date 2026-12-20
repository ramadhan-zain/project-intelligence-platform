import { QUEUES } from "@pip/contracts";
import { createDatabase } from "@pip/db";
import { Redis } from "ioredis";
import { releaseVersion } from "./lib/version.js";
import { handleEventJob } from "./processors/events.js";
import { startQueueWorker } from "./runtime/index.js";

const connection = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: null,
});
const { db, sql } = createDatabase();

// Each `events` job applies one stored event in its organization's tenant scope (T-051).
const worker = startQueueWorker({ db, connection, queue: QUEUES.events, handler: handleEventJob });

console.log(JSON.stringify({ msg: "worker started", version: releaseVersion(), queue: QUEUES.events }));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await worker.close();
    connection.disconnect();
    await sql.end({ timeout: 5 });
    process.exit(0);
  });
}
