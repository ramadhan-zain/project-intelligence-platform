// Repository integrations: full resync and health (T-054, FR-3.17–FR-3.19; OQ-130–OQ-134). Both need
// `project.manage` on the repository's project (403 for other readers, 404 outside it). A resync request is
// audited in the transaction that queues its jobs, so it is recorded exactly when they are queued.
import { randomUUID } from "node:crypto";
import {
  getRepositoryHealthRoute,
  type IntegrationHealthEntry,
  requestSyncRoute,
  type SyncDiagnostic,
  type SyncRunEntry,
} from "@pip/contracts";
import {
  type Database,
  getRepository,
  listRepositoryIntegrations,
  listSyncRuns,
  type RepositoryIntegration,
  recordSyncRequest,
  type SyncRun,
  withTenant,
} from "@pip/db";
import { assessIntegrationHealth } from "@pip/domain";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { requireRepository } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";

/**
 * A `sync` job as the worker reads it (apps/worker `SyncJobData`). No `user_id`: the sync runs as the system, so
 * what it writes is not attributed to the requester; the audit entry names them.
 */
export interface SyncJob {
  organization_id: string;
  project_id: string;
  /** `full` from a resync request (T-054); `initial` when the GitHub App connects the repository (T-040);
   * `incremental` after a push to the default branch (T-053). */
  kind: "initial" | "full" | "incremental";
  integration_id: string;
}

/** Adds the jobs to the `sync` queue, each under its `job_id`; rejects when the queue cannot take them. */
export type EnqueueSync = (jobs: { id: string; data: SyncJob }[]) => Promise<void>;

export interface IntegrationHealthDeps {
  db: Database;
  /** Without it a resync request answers `503 unavailable`. */
  enqueueSync?: EnqueueSync;
}

const REFUSAL = "Only owners, admins and the project's managers run and inspect repository synchronization";
const RUNS_SHOWN = 10;

const diagnosticsOf = (run: SyncRun | undefined): SyncDiagnostic[] =>
  Array.isArray(run?.diagnostics) ? (run.diagnostics as SyncDiagnostic[]) : [];

function toRunEntry(run: SyncRun): SyncRunEntry {
  const diagnostics = diagnosticsOf(run);
  return {
    id: run.id,
    kind: run.kind as SyncRunEntry["kind"],
    result: run.result as SyncRunEntry["result"],
    commit_sha: run.commitSha,
    adapter_version: run.adapterVersion,
    started_at: run.startedAt.toISOString(),
    finished_at: run.finishedAt.toISOString(),
    counts: (run.counts ?? {}) as Record<string, unknown>,
    diagnostic_counts: {
      error: diagnostics.filter((d) => d.severity === "error").length,
      warning: diagnostics.filter((d) => d.severity === "warning").length,
    },
    error: run.error,
  };
}

function toHealthEntry(
  integration: RepositoryIntegration,
  runs: SyncRun[],
  now: Date,
): IntegrationHealthEntry {
  const latest = runs[0];
  const diagnostics = diagnosticsOf(latest);
  const assessment = assessIntegrationHealth({
    status: integration.status,
    syncMode: integration.syncMode,
    latestRun: latest
      ? {
          result: latest.result as "succeeded" | "failed",
          finishedAt: latest.finishedAt,
          errorDiagnostics: diagnostics.filter((d) => d.severity === "error").length,
        }
      : null,
    now,
  });
  const lastSuccess = runs.find((r) => r.result === "succeeded");
  return {
    integration_id: integration.id,
    adapter_type: integration.adapterType,
    adapter_version: integration.adapterVersion,
    sync_mode: integration.syncMode as IntegrationHealthEntry["sync_mode"],
    status: integration.status,
    health: assessment.health,
    paused: assessment.paused,
    reasons: assessment.reasons,
    last_success_at: lastSuccess?.finishedAt.toISOString() ?? null,
    runs: runs.map(toRunEntry),
    diagnostics,
    task_sources: Array.isArray(latest?.taskSources)
      ? (latest.taskSources as IntegrationHealthEntry["task_sources"])
      : [],
  };
}

export function registerIntegrationHealthRoutes(
  app: FastifyInstance,
  { db, enqueueSync }: IntegrationHealthDeps,
): void {
  registerRoute(app, requestSyncRoute, async ({ params, req, reply }) => {
    const principal = req.principal as Principal;
    const standing = await requireRepository(db, principal, params.repositoryId, "project.manage", REFUSAL);
    const ctx = { orgId: standing.orgId, userId: principal.userId };
    const jobs = await withTenant(db, ctx, async (tx) => {
      const integrations = await listRepositoryIntegrations(tx, params.repositoryId);
      if (integrations.length === 0) {
        throw new HttpError("no_integration", "The repository has no integration to synchronize yet");
      }
      const running = integrations.filter((i) => i.status !== "paused");
      if (running.length === 0) {
        throw new HttpError("integration_paused", "Every integration of the repository is paused");
      }
      if (!enqueueSync) throw new HttpError("unavailable", "The job queue is not available; try again later");
      const queued = running.map((integration) => ({
        id: `full-${integration.id}-${randomUUID()}`,
        data: {
          organization_id: standing.orgId,
          project_id: standing.project.id,
          kind: "full" as const,
          integration_id: integration.id,
        },
      }));
      for (const job of queued) {
        await recordSyncRequest(tx, {
          projectId: standing.project.id,
          repositoryId: params.repositoryId,
          integrationId: job.data.integration_id,
          jobId: job.id,
        });
      }
      // Last, inside the transaction: a queue that refuses the jobs rolls the audit entries back.
      try {
        await enqueueSync(queued);
      } catch {
        throw new HttpError("unavailable", "The job queue is not available; try again later");
      }
      return queued;
    });
    reply.code(202);
    return {
      repository_id: params.repositoryId,
      jobs: jobs.map((j) => ({ integration_id: j.data.integration_id, job_id: j.id })),
    };
  });

  registerRoute(app, getRepositoryHealthRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireRepository(db, principal, params.repositoryId, "project.manage", REFUSAL);
    const now = new Date();
    return withTenant(db, { orgId: standing.orgId, userId: principal.userId }, async (tx) => {
      const repository = await getRepository(tx, params.repositoryId);
      if (!repository) throw new HttpError("not_found", "Repository not found");
      const integrations = await listRepositoryIntegrations(tx, params.repositoryId);
      const entries: IntegrationHealthEntry[] = [];
      for (const integration of integrations) {
        const runs = await listSyncRuns(tx, integration.id, RUNS_SHOWN);
        entries.push(toHealthEntry(integration, runs, now));
      }
      return {
        repository_id: repository.id,
        last_synced_at: repository.lastSyncedAt?.toISOString() ?? null,
        integrations: entries,
      };
    });
  });
}
