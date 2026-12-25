// Sync runs and integration health inputs (T-054, FR-3.17–FR-3.19; OQ-130–OQ-134): each pull synchronization of an
// integration is kept with its counts and diagnostics; a run that failed sets the integration to `error`. The
// repository scope lookup lets `/api/repositories/:repositoryId/*` find its organization before a tenant is set.
import type { SyncRunKind, SyncRunResult } from "@pip/contracts";
import { and, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import type { IntegrationStatus } from "./repositories.js";
import { syncRuns } from "./schema/events.js";
import { repositories, repositoryIntegrations } from "./schema/tenancy.js";
import { type TenantTransaction, withUser } from "./tenant.js";
import type { Database } from "./types.js";

export type SyncRun = typeof syncRuns.$inferSelect;

export interface NewSyncRun {
  organizationId: string;
  projectId: string;
  repositoryId: string;
  integrationId: string;
  kind: SyncRunKind;
  result: SyncRunResult;
  commitSha?: string | null;
  adapterVersion: string;
  startedAt: Date;
  finishedAt: Date;
  counts?: Record<string, unknown>;
  diagnostics?: unknown[];
  taskSources?: unknown[];
  /** Required when the run failed: one line, no stack. */
  error?: string | null;
}

/** Stores one run. */
export async function recordSyncRun(tx: TenantTransaction, run: NewSyncRun): Promise<SyncRun> {
  const [row] = await tx
    .insert(syncRuns)
    .values({
      ...run,
      commitSha: run.commitSha ?? null,
      counts: run.counts ?? {},
      diagnostics: run.diagnostics ?? [],
      taskSources: run.taskSources ?? [],
      error: run.error ?? null,
    })
    .returning();
  if (!row) throw new Error("sync run not stored");
  return row;
}

/** The head commit of the integration's latest succeeded run, or null before any (T-053: the incremental base). */
export async function lastSyncedCommit(tx: TenantTransaction, integrationId: string): Promise<string | null> {
  const [row] = await tx
    .select({ commitSha: syncRuns.commitSha })
    .from(syncRuns)
    .where(
      and(
        eq(syncRuns.integrationId, integrationId),
        eq(syncRuns.result, "succeeded"),
        isNotNull(syncRuns.commitSha),
      ),
    )
    .orderBy(desc(syncRuns.finishedAt), desc(syncRuns.createdAt))
    .limit(1);
  return row?.commitSha ?? null;
}

/**
 * The current organization's integrations the consistency pull reads (OQ-017, OQ-139): sync mode `pull` or
 * `hybrid`, synchronized at least once (`active`) or failing (`error`), of a repository that is not removed.
 */
export async function listScheduledIntegrations(
  tx: TenantTransaction,
): Promise<{ integrationId: string; projectId: string }[]> {
  return tx
    .select({ integrationId: repositoryIntegrations.id, projectId: repositoryIntegrations.projectId })
    .from(repositoryIntegrations)
    .innerJoin(repositories, eq(repositories.id, repositoryIntegrations.repositoryId))
    .where(
      and(
        inArray(repositoryIntegrations.syncMode, ["pull", "hybrid"]),
        inArray(repositoryIntegrations.status, ["active", "error"]),
        isNull(repositories.removedAt),
      ),
    )
    .orderBy(repositoryIntegrations.id);
}

/** The integration's latest runs, newest first. */
export async function listSyncRuns(
  tx: TenantTransaction,
  integrationId: string,
  limit: number,
): Promise<SyncRun[]> {
  return tx
    .select()
    .from(syncRuns)
    .where(eq(syncRuns.integrationId, integrationId))
    .orderBy(desc(syncRuns.finishedAt), desc(syncRuns.createdAt))
    .limit(limit);
}

/**
 * A sync that failed for good (OQ-132): the integration and its repository become `error`. A paused integration
 * stays paused. Returns false when the current organization has no such integration.
 */
export async function markIntegrationError(tx: TenantTransaction, integrationId: string): Promise<boolean> {
  const [row] = await tx
    .update(repositoryIntegrations)
    .set({ status: "error" })
    .where(and(eq(repositoryIntegrations.id, integrationId), ne(repositoryIntegrations.status, "paused")))
    .returning({ repositoryId: repositoryIntegrations.repositoryId });
  if (!row) return false;
  await tx
    .update(repositories)
    .set({ integrationStatus: "error" })
    .where(eq(repositories.id, row.repositoryId));
  return true;
}

/** An integration of a repository, as health reports it. */
export interface RepositoryIntegration {
  id: string;
  adapterType: string;
  adapterVersion: string;
  syncMode: string;
  status: IntegrationStatus;
}

/** The repository's integrations, by adapter type. */
export async function listRepositoryIntegrations(
  tx: TenantTransaction,
  repositoryId: string,
): Promise<RepositoryIntegration[]> {
  return tx
    .select({
      id: repositoryIntegrations.id,
      adapterType: repositoryIntegrations.adapterType,
      adapterVersion: repositoryIntegrations.adapterVersion,
      syncMode: repositoryIntegrations.syncMode,
      status: sql<IntegrationStatus>`${repositoryIntegrations.status}`,
    })
    .from(repositoryIntegrations)
    .where(eq(repositoryIntegrations.repositoryId, repositoryId))
    .orderBy(repositoryIntegrations.adapterType);
}

/** A full resync asked for by the acting user, audited in the transaction that queues it (OQ-130). */
export async function recordSyncRequest(
  tx: TenantTransaction,
  request: { projectId: string; repositoryId: string; integrationId: string; jobId: string },
): Promise<void> {
  await recordAudit(tx, {
    action: "integration.sync_requested",
    targetType: "repository_integration",
    targetId: request.integrationId,
    projectId: request.projectId,
    after: { kind: "full", repository_id: request.repositoryId, job_id: request.jobId },
  });
}

/**
 * The repository's organization and project, when `userId` is an active member of that organization; null
 * otherwise, whether or not it exists.
 */
export async function findRepositoryScope(
  db: Database,
  userId: string,
  repositoryId: string,
): Promise<{ orgId: string; projectId: string } | null> {
  const rows = await withUser(db, userId, (tx) =>
    tx.execute(sql`select organization_id, project_id from app.find_repository_scope(${repositoryId})`),
  );
  const row = rows[0] as { organization_id: string; project_id: string } | undefined;
  return row ? { orgId: row.organization_id, projectId: row.project_id } : null;
}
