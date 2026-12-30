import { QUEUES } from "@pip/contracts";
import { createDatabase, keyringFromEnv } from "@pip/db";
import { Redis } from "ioredis";
import { DOCUMENTATION_JOB, DOCUMENTATION_SCHEDULE, runDocumentationSync } from "./jobs/documentation.js";
import { NOTIFICATIONS_JOB, NOTIFICATIONS_SCHEDULE, runNotifications } from "./jobs/notifications.js";
import { REPORTS_JOB, REPORTS_SCHEDULE, runReports } from "./jobs/reports/index.js";
import { retentionConfig, startRetention } from "./jobs/retention.js";
import { releaseVersion } from "./lib/version.js";
import { createEventJobHandler } from "./processors/events.js";
import { releaseReaderFrom } from "./processors/git-release.js";
import { githubReaderFromEnv } from "./providers/github/index.js";
import { gitlabReaderFromEnv } from "./providers/gitlab/index.js";
import { JobRefusedError, startQueueWorker } from "./runtime/index.js";
import { createSyncJobHandler, recordFailedSync } from "./sync/job.js";
import { readerByProvider } from "./sync/reader.js";
import { eventQueueProducer, RECOVERY_JOB, RECOVERY_SCHEDULE, runRecovery } from "./sync/recovery.js";
import {
  CONSISTENCY_JOB,
  CONSISTENCY_SCHEDULE,
  runConsistencyPulls,
  syncQueueProducer,
} from "./sync/schedule.js";
import { taskTrackerReader } from "./sync/trackers.js";

const connection = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: null,
});
const { db, sql } = createDatabase();
// Integration credentials (Notion sources, Linear and Jira trackers) decrypt with SECRETS_ENCRYPTION_KEY; without it
// they are not read.
const keyring = process.env.SECRETS_ENCRYPTION_KEY ? keyringFromEnv() : null;

// Each `sync` job reads a repository through its provider's reader (T-052, T-054, OQ-126): GitHub through the App's
// installation token (T-040), GitLab through `GITLAB_TOKEN` (T-095). Without credentials only an explicit
// `GITHUB_API_URL` / `GITLAB_API_URL` (a mock) is read; else a sync job of that provider is refused, dead-lettered
// and kept as a failed run (OQ-132). A repository whose tasks come from Linear or Jira (T-124) is read with its
// project's tracker credentials.
const readerFor = readerByProvider({
  github: githubReaderFromEnv(process.env),
  gitlab: gitlabReaderFromEnv(process.env),
});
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
          `job refused: no repository reader for provider ${provider} (set GITHUB_APP_ID or GITLAB_TOKEN)`,
        );
      }),
    undefined,
    keyring ? { trackers: taskTrackerReader({ keyring }) } : {},
  ),
  onDeadLetter: recordFailedSync,
});

// Daily retention (T-056, OQ-023, OQ-135); a bad period in the environment stops the worker at start. The hybrid
// consistency pull (T-053, OQ-017) queues an incremental sync of every pull and hybrid integration every 6 hours.
// Sync recovery (T-055, OQ-144) hands unprocessed events and lost initial syncs back to the queues every 5 minutes.
// In-app notifications (T-086, OQ-172) are made from what changed, every minute. External documentation sources
// (T-097, OQ-175) are read every 15 minutes with their tokens, decrypted with SECRETS_ENCRYPTION_KEY; without the key
// the job does not run. Structured reports (T-087, OQ-029, OQ-180) are checked every 15 minutes and made from 08:00
// in each organization's time zone.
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
  { name: NOTIFICATIONS_JOB, schedule: NOTIFICATIONS_SCHEDULE, run: () => runNotifications(db) },
  { name: REPORTS_JOB, schedule: REPORTS_SCHEDULE, run: () => runReports(db) },
  ...(keyring
    ? [
        {
          name: DOCUMENTATION_JOB,
          schedule: DOCUMENTATION_SCHEDULE,
          run: () => runDocumentationSync(db, { keyring }),
        },
      ]
    : []),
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
