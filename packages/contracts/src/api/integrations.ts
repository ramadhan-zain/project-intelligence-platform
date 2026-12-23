// Repository integrations: full resync and health (T-054, FR-3.17–FR-3.19; OQ-130–OQ-134). Both need
// `project.manage` on the repository's project; a repository the caller may not read is 404.
import { z } from "zod";
import {
  IntegrationHealth,
  IntegrationHealthReason,
  IntegrationMode,
  IntegrationStatus,
  SyncRunKind,
  SyncRunResult,
} from "../enums.js";
import { defineRoute } from "./route.js";

const RepositoryParams = z.object({ repositoryId: z.uuid() });
const Timestamp = z.iso.datetime({ offset: true });

/** Only a full resync is started by hand; the initial sync starts when a repository is connected (OQ-129). */
export const RequestSyncBody = z
  .object({ kind: z.literal("full").default("full") })
  .default({ kind: "full" });
export type RequestSyncBody = z.infer<typeof RequestSyncBody>;

export const SyncRequested = z.object({
  repository_id: z.uuid(),
  /** One job per integration that is not paused. */
  jobs: z.array(z.object({ integration_id: z.uuid(), job_id: z.string() })),
});
export type SyncRequested = z.infer<typeof SyncRequested>;

/** A problem a sync met (unmapped status, unparseable entry, unreadable file…), by the part that reported it. */
export const SyncDiagnostic = z.object({
  area: z.enum(["configuration", "tasks", "documents", "decisions"]),
  code: z.string(),
  severity: z.enum(["error", "warning"]),
  path: z.string(),
  line: z.number().int().optional(),
  external_id: z.string().optional(),
  message: z.string(),
});
export type SyncDiagnostic = z.infer<typeof SyncDiagnostic>;

export const SyncRunEntry = z.object({
  id: z.uuid(),
  kind: SyncRunKind,
  result: SyncRunResult,
  /** Head commit read; null when the run failed before reading one. */
  commit_sha: z.string().nullable(),
  adapter_version: z.string(),
  started_at: Timestamp,
  finished_at: Timestamp,
  /** Created, updated, unchanged… per kind of item; `removed` and `restored` on a full resync. */
  counts: z.record(z.string(), z.unknown()),
  diagnostic_counts: z.object({ error: z.number().int(), warning: z.number().int() }),
  /** One line; set when the run failed. */
  error: z.string().nullable(),
});
export type SyncRunEntry = z.infer<typeof SyncRunEntry>;

export const IntegrationHealthEntry = z.object({
  integration_id: z.uuid(),
  adapter_type: z.string(),
  /** The adapter version the integration runs (FR-3.18). */
  adapter_version: z.string(),
  sync_mode: IntegrationMode,
  status: IntegrationStatus,
  health: IntegrationHealth,
  paused: z.boolean(),
  /** Why it is not `ok`, most severe first. */
  reasons: z.array(IntegrationHealthReason),
  last_success_at: Timestamp.nullable(),
  /** The 10 latest runs, newest first. */
  runs: z.array(SyncRunEntry),
  /** Of the latest run. */
  diagnostics: z.array(SyncDiagnostic),
  /** Task files the latest run found by convention while no task source is configured (FR-3.14). */
  task_sources: z.array(z.object({ path: z.string(), configured: z.boolean() })),
});
export type IntegrationHealthEntry = z.infer<typeof IntegrationHealthEntry>;

export const RepositoryHealth = z.object({
  repository_id: z.uuid(),
  last_synced_at: Timestamp.nullable(),
  integrations: z.array(IntegrationHealthEntry),
});
export type RepositoryHealth = z.infer<typeof RepositoryHealth>;

export const requestSyncRoute = defineRoute({
  method: "POST",
  path: "/api/repositories/:repositoryId/sync",
  operationId: "requestRepositorySync",
  summary:
    "Start a full resync of each integration of the repository that is not paused; audited (project managers; FR-3.17)",
  tag: "integrations",
  auth: "member",
  params: RepositoryParams,
  body: RequestSyncBody,
  responses: { 202: SyncRequested },
  errors: [
    "validation_failed",
    "unauthorized",
    "forbidden",
    "not_found",
    "no_integration",
    "integration_paused",
    "unavailable",
  ],
});

export const getRepositoryHealthRoute = defineRoute({
  method: "GET",
  path: "/api/repositories/:repositoryId/health",
  operationId: "getRepositoryHealth",
  summary:
    "Health, adapter version, latest runs and diagnostics of each integration of the repository (project managers; FR-3.18, FR-3.19)",
  tag: "integrations",
  auth: "member",
  params: RepositoryParams,
  responses: { 200: RepositoryHealth },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const INTEGRATION_ROUTES = [requestSyncRoute, getRepositoryHealthRoute] as const;
