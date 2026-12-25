// Incremental synchronization (T-053, FR-3.16, OQ-139): after a push to the default branch, or on the consistency
// schedule, only what changed since the last synced commit is read. The base is the head of the integration's
// latest succeeded run, not the push's `before`, so a missed or out-of-order push is caught up too. Without a base
// (never synced) it is an initial sync; when the head has not moved, the run is stored with nothing read.
import { BUILT_IN_ADAPTER_VERSION } from "@pip/contracts";
import {
  lastSyncedCommit,
  markSynchronized,
  recordSyncRun,
  type SyncTarget,
  type TenantTransaction,
} from "@pip/db";
import { runRepositorySync, type SyncReport } from "./initial.js";
import type { RepositoryReader } from "./reader.js";

/** Runs an incremental sync of `target` through `reader` in `tx`; `now` is the sync's time. */
export async function runIncrementalSync(
  tx: TenantTransaction,
  target: SyncTarget,
  reader: RepositoryReader,
  now: Date = new Date(),
): Promise<SyncReport> {
  const base = await lastSyncedCommit(tx, target.integrationId);
  if (!base) return runRepositorySync(tx, target, reader, "initial", now);

  const startedAt = new Date();
  const head = await reader.headCommit(target.repository.defaultBranch);
  if (head.sha === base) return unchanged(tx, target, head.sha, startedAt, now);

  const files = reader.compare ? await reader.compare(base, head.sha) : null;
  const changed = files
    ? new Set(files.flatMap((f) => (f.previous_path ? [f.path, f.previous_path] : [f.path])))
    : null;
  return runRepositorySync(tx, target, reader, "incremental", now, { head, changed });
}

/** The head is the last synced commit: a run with zero counts keeps health fresh (OQ-133) and reads no file. */
async function unchanged(
  tx: TenantTransaction,
  target: SyncTarget,
  sha: string,
  startedAt: Date,
  now: Date,
): Promise<SyncReport> {
  const zero = { created: 0, updated: 0, unchanged: 0 };
  const report: SyncReport = {
    kind: "incremental",
    integration_id: target.integrationId,
    commit_sha: sha,
    adapter_version: BUILT_IN_ADAPTER_VERSION,
    tasks: { applied: 0, skipped: 0, conflict: 0, failed: 0, duplicate: 0 },
    documents: { ...zero },
    decisions: { ...zero },
    commits: 0,
    pull_requests: 0,
    removed: { tasks: 0, documents: 0, decisions: 0 },
    restored: { documents: 0, decisions: 0 },
    task_sources: [],
    diagnostics: [],
  };
  await markSynchronized(tx, target, now, BUILT_IN_ADAPTER_VERSION);
  await recordSyncRun(tx, {
    organizationId: target.organizationId,
    projectId: target.projectId,
    repositoryId: target.repository.id,
    integrationId: target.integrationId,
    kind: "incremental",
    result: "succeeded",
    commitSha: sha,
    adapterVersion: BUILT_IN_ADAPTER_VERSION,
    startedAt,
    finishedAt: new Date(),
    counts: { unchanged: true },
    diagnostics: [],
    taskSources: [],
  });
  return report;
}
