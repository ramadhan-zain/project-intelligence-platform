import { createDatabase, createSql, keyringFromEnv, pingDatabase } from "@pip/db";
import { Redis } from "ioredis";
import { mailerFromEnv } from "./mail/index.js";
import { authConfigFromEnv, buildServer, createEventsQueue, createSyncQueue } from "./server.js";

const sql = createSql();
const { db } = createDatabase(sql);
const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
const redis = new Redis(redisUrl, {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
});
// The producer side of the `events` queue. No offline queue: while Redis is down an add fails at once and the
// event stays stored but unqueued (OQ-119), instead of holding the request open.
const queueConnection = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
const { queue: eventsQueue, enqueue } = createEventsQueue(queueConnection);
const { queue: syncQueue, enqueue: enqueueSync } = createSyncQueue(queueConnection);

// GitHub App webhooks (T-040) need the App's webhook secret; without it the route is not served.
const githubSecret = process.env.GITHUB_WEBHOOK_SECRET;
// GitLab webhooks (T-095) need the secret token set on the GitLab webhook; without it the route is not served.
const gitlabSecret = process.env.GITLAB_WEBHOOK_SECRET;
// Documentation source tokens (T-097) are encrypted with SECRETS_ENCRYPTION_KEY; without it they cannot be added.
const keyring = process.env.SECRETS_ENCRYPTION_KEY ? keyringFromEnv() : undefined;

const app = buildServer({
  logger: true,
  auth: { db, config: authConfigFromEnv(), mailer: mailerFromEnv() },
  realtime: { sql },
  intake: { db, enqueue },
  enqueueSync,
  ...(githubSecret ? { githubWebhooks: { db, secret: githubSecret, enqueue, enqueueSync } } : {}),
  ...(gitlabSecret ? { gitlabWebhooks: { db, secret: gitlabSecret, enqueue, enqueueSync } } : {}),
  // Linear and Jira webhooks (T-128) verify with secrets encrypted under the same key.
  ...(keyring ? { keyring, trackerWebhooks: { db, keyring, enqueueSync } } : {}),
  checks: {
    postgres: () => pingDatabase(sql),
    redis: async () => (await redis.ping().catch(() => "")) === "PONG",
  },
});
eventsQueue.on("error", (err) => app.log.warn({ err }, "events queue unavailable"));
syncQueue.on("error", (err) => app.log.warn({ err }, "sync queue unavailable"));

const port = Number(process.env.API_PORT ?? 3001);
await app.listen({ host: "0.0.0.0", port });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await app.close();
    await eventsQueue.close().catch(() => {});
    await syncQueue.close().catch(() => {});
    await sql.end({ timeout: 5 });
    redis.disconnect();
    queueConnection.disconnect();
    process.exit(0);
  });
}
