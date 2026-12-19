import { QUEUES } from "@pip/contracts";
import { createDatabase } from "@pip/db";
import { Redis } from "ioredis";
import { releaseVersion } from "./lib/version.js";
import { startQueueWorker } from "./runtime/index.js";

const connection = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: null,
});
const { db, sql } = createDatabase();

// Event processing arrives with T-051. Until then the events queue runs through the tenant-scoped runtime
// and logs each job.
const worker = startQueueWorker({
  db,
  connection,
  queue: QUEUES.events,
  handler: async ({ job, tenant }) => {
    console.log(
      JSON.stringify({ msg: "event job received", id: job.id, name: job.name, organization: tenant.orgId }),
    );
  },
});

console.log(JSON.stringify({ msg: "worker started", version: releaseVersion(), queue: QUEUES.events }));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await worker.close();
    connection.disconnect();
    await sql.end({ timeout: 5 });
    process.exit(0);
  });
}
