// `make replay-dead-letters [ORG=<uuid>] [QUEUE=<name>]`: re-enqueue every dead letter not yet replayed
// (T-050, FR-9.12), as the owner role, which crosses organizations (like `db:rotate-secrets`).
import { parseArgs } from "node:util";
import { QUEUES } from "@pip/contracts";
import { createDatabase, createSql } from "@pip/db";
import type { Queue } from "bullmq";
import { Redis } from "ioredis";
import { createQueue, replayDeadLetters } from "../src/runtime/index.js";

const ownerUrl = process.env.DATABASE_MIGRATION_URL;
if (!ownerUrl) {
  console.error("DATABASE_MIGRATION_URL must be set (see .env.example)");
  process.exit(1);
}
const { values } = parseArgs({ options: { org: { type: "string" }, queue: { type: "string" } } });

const sql = createSql(ownerUrl);
const connection = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: null,
});
const queues = new Map<string, Queue>(
  Object.values(QUEUES).map((name) => [name, createQueue(name, connection)]),
);
try {
  const { db } = createDatabase(sql);
  const result = await replayDeadLetters(db, (name) => queues.get(name), {
    organizationId: values.org,
    queue: values.queue,
  });
  console.log(`replayed ${result.replayed} dead letter(s); ${result.skipped} on unknown queues skipped`);
  if (result.skipped > 0) process.exitCode = 1;
} finally {
  await Promise.all([...queues.values()].map((q) => q.close()));
  connection.disconnect();
  await sql.end({ timeout: 5 });
}
