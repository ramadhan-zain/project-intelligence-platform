// The `sync` queue (ARCHITECTURE.md §2; OQ-129, OQ-130, OQ-132, OQ-139): a job `{ kind, integration_id }` runs an
// initial sync, a full resync or an incremental sync of one integration through its provider's reader. A job that fails for good is kept as a
// `failed` run and sets the integration to `error`.
import { BUILT_IN_ADAPTER_VERSION, SyncRunKind } from "@pip/contracts";
import {
  getSyncTarget,
  markEventsEnqueued,
  markIntegrationError,
  recordEvents,
  recordSyncRun,
  type SyncTarget,
  type TenantTransaction,
} from "@pip/db";
import { processEvent } from "../processors/events.js";
import {
  type DeadLetterHook,
  isUuid,
  type JobHandler,
  JobRefusedError,
  type TenantJobData,
} from "../runtime/index.js";
import { runFullResync } from "./full.js";
import { runIncrementalSync } from "./incremental.js";
import { runInitialSync } from "./initial.js";
import type { ReaderFactory, RepositoryReader } from "./reader.js";
import type { TrackerIssueReader } from "./trackers.js";

/** What a `sync` job carries. */
export interface SyncJobData extends TenantJobData {
  kind: SyncRunKind;
  integration_id: string;
}

export interface SyncJobOptions {
  /** Reads Linear and Jira issues with the project's credentials (T-124); without it those sources are not read. */
  trackers?: TrackerIssueReader;
}

/**
 * The `sync` queue handler: refuses a job of an unknown kind or without a known integration of its organization,
 * leaves a paused integration alone, and otherwise runs the sync through the reader of the repository's provider,
 * with the project's Linear and Jira issues when the worker can read them.
 */
export function createSyncJobHandler(
  readerFor: ReaderFactory,
  log: (entry: Record<string, unknown>) => void = (entry) => console.log(JSON.stringify(entry)),
  options: SyncJobOptions = {},
): JobHandler<SyncJobData> {
  return async ({ job, tx }) => {
    const kind = SyncRunKind.safeParse(job.data.kind);
    if (!kind.success) throw new JobRefusedError(`job refused: unknown sync kind ${job.data.kind}`);
    if (!isUuid(job.data.integration_id)) {
      throw new JobRefusedError("job refused: integration_id is missing or not a UUID");
    }
    const target = await getSyncTarget(tx, job.data.integration_id);
    if (!target) throw new JobRefusedError(`job refused: integration ${job.data.integration_id} not found`);
    if (target.status === "paused") return { skipped: "integration_paused" };

    const opened = await readerFor({
      provider: target.repository.provider,
      externalId: target.repository.externalId,
      url: target.repository.url,
      integrationId: target.integrationId,
      configuration: target.configuration,
    });
    const { trackers } = options;
    const reader: RepositoryReader = trackers
      ? {
          ...opened,
          listTrackerIssues: (provider, key) => trackers(tx, target.projectId, provider, key),
        }
      : opened;
    if (kind.data === "initial") await recordConnected(tx, target, reader);
    const run =
      kind.data === "full"
        ? runFullResync
        : kind.data === "incremental"
          ? runIncrementalSync
          : runInitialSync;
    const report = await run(tx, target, reader);
    log({
      msg: `${kind.data} sync finished`,
      integration_id: report.integration_id,
      commit_sha: report.commit_sha,
      tasks: report.tasks,
      documents: report.documents,
      decisions: report.decisions,
      commits: report.commits,
      pull_requests: report.pull_requests,
      ...(report.removed ? { removed: report.removed } : {}),
      diagnostics: report.diagnostics.length,
    });
    return report;
  };
}

/**
 * `git.repository_connected` (FR-4.3, github-integration.md §Mapping): when a provider connected the repository
 * (its integration's adapter type is the provider: the GitHub App, a GitLab webhook), its initial sync reads the
 * repository's id and default branch and records the event, once per integration and installation, applied here
 * like the sync's own events.
 */
async function recordConnected(tx: TenantTransaction, target: SyncTarget, reader: RepositoryReader) {
  if (target.adapterType !== target.repository.provider || !reader.describe) return;
  const repository = await reader.describe();
  const installation = (target.configuration as { github?: { installation_id?: number } }).github
    ?.installation_id;
  const payload = {
    provider: target.repository.provider,
    external_id: repository.id,
    full_name: repository.full_name,
    default_branch: repository.default_branch,
  };
  const { stored } = await recordEvents(tx, [
    {
      organizationId: target.organizationId,
      projectId: target.projectId,
      repositoryId: target.repository.id,
      integrationId: target.integrationId,
      eventType: "git.repository_connected",
      schemaVersion: 1,
      sourceType: "git_provider",
      sourceName: target.adapterType,
      adapterVersion: null,
      entityType: "branch",
      entityExternalId: repository.default_branch,
      externalEventId: `connected:${target.integrationId}:${installation ?? "none"}`,
      occurredAt: new Date(),
      sequence: null,
      payload,
      rawText: JSON.stringify(payload),
    },
  ]);
  await markEventsEnqueued(
    tx,
    stored.map((e) => e.id),
  );
  for (const event of stored) await processEvent(tx, event);
}

/**
 * After a sync job's last attempt (OQ-132): a `failed` run with the error, and the integration and its repository
 * set to `error`. A job of an unknown kind, or for an integration the organization does not have, leaves nothing.
 */
export const recordFailedSync: DeadLetterHook<SyncJobData> = async ({ job, tx, error }) => {
  const kind = SyncRunKind.safeParse(job.data.kind);
  if (!kind.success || !isUuid(job.data.integration_id)) return;
  const target = await getSyncTarget(tx, job.data.integration_id);
  if (!target) return;
  const finishedAt = new Date();
  const startedAt = job.processedOn ? new Date(Math.min(job.processedOn, finishedAt.getTime())) : finishedAt;
  await recordSyncRun(tx, {
    organizationId: target.organizationId,
    projectId: target.projectId,
    repositoryId: target.repository.id,
    integrationId: target.integrationId,
    kind: kind.data,
    result: "failed",
    adapterVersion: BUILT_IN_ADAPTER_VERSION,
    startedAt,
    finishedAt,
    error,
  });
  await markIntegrationError(tx, target.integrationId);
};
