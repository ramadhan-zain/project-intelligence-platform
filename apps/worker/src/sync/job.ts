// The `sync` queue (ARCHITECTURE.md §2; OQ-129, OQ-130, OQ-132): a job `{ kind, integration_id }` runs an initial
// sync or a full resync of one integration through its provider's reader. A job that fails for good is kept as a
// `failed` run and sets the integration to `error`.
import { BUILT_IN_ADAPTER_VERSION, SyncRunKind } from "@pip/contracts";
import { getSyncTarget, markIntegrationError, recordSyncRun } from "@pip/db";
import {
  type DeadLetterHook,
  isUuid,
  type JobHandler,
  JobRefusedError,
  type TenantJobData,
} from "../runtime/index.js";
import { runFullResync } from "./full.js";
import { runInitialSync } from "./initial.js";
import type { ReaderFactory } from "./reader.js";

/** What a `sync` job carries. */
export interface SyncJobData extends TenantJobData {
  kind: SyncRunKind;
  integration_id: string;
}

/**
 * The `sync` queue handler: refuses a job of an unknown kind or without a known integration of its organization,
 * leaves a paused integration alone, and otherwise runs the sync through the reader of the repository's provider.
 */
export function createSyncJobHandler(
  readerFor: ReaderFactory,
  log: (entry: Record<string, unknown>) => void = (entry) => console.log(JSON.stringify(entry)),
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

    const reader = await readerFor({
      provider: target.repository.provider,
      externalId: target.repository.externalId,
      url: target.repository.url,
      integrationId: target.integrationId,
    });
    const run = kind.data === "full" ? runFullResync : runInitialSync;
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
