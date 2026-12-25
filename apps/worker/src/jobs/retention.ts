// Retention job (T-056, NFR-14; OQ-023, OQ-135). Once a day, for each organization in its own tenant context, raw
// payloads past their period are dropped (event metadata kept), audit entries past theirs are pruned and sync runs
// past theirs are pruned except each integration's latest. Document versions are kept. Periods come from the
// environment, defaults from OQ-023; `RETENTION_DRY_RUN=true` counts without changing anything. Counts are logged.
import { QUEUES } from "@pip/contracts";
import {
  applyRetention,
  type Database,
  maintenanceOrganizationIds,
  type RetentionCounts,
  type RetentionCutoffs,
  withTenant,
} from "@pip/db";
import { Queue, Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { Log } from "../runtime/index.js";

export interface RetentionConfig {
  /** Days a raw event payload is kept (OQ-023: 180). */
  payloadDays: number;
  /** Days an audit entry is kept (OQ-023: 2 years); at least 365, which the database also enforces. */
  auditDays: number;
  /** Days a sync run is kept beyond each integration's latest 10 (OQ-135: 180). */
  syncRunDays: number;
  dryRun: boolean;
}

export const RETENTION_DEFAULTS: RetentionConfig = {
  payloadDays: 180,
  auditDays: 730,
  syncRunDays: 180,
  dryRun: false,
};

/** Minimum audit period: the floor `app.prune_audit_log` enforces (OQ-135). */
export const AUDIT_DAYS_FLOOR = 365;

/** Daily at 03:30 UTC (OQ-135). */
export const RETENTION_SCHEDULE = { pattern: "30 3 * * *", tz: "UTC" } as const;
export const RETENTION_JOB = "retention";

function days(env: NodeJS.ProcessEnv, name: string, fallback: number, min = 1): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < min) {
    throw new Error(`${name} must be a whole number of days, at least ${min}; got "${raw}"`);
  }
  return Number(raw);
}

/** The periods from `RETENTION_PAYLOAD_DAYS`, `RETENTION_AUDIT_DAYS`, `RETENTION_SYNC_RUN_DAYS`, `RETENTION_DRY_RUN`. */
export function retentionConfig(env: NodeJS.ProcessEnv = process.env): RetentionConfig {
  const dryRun = env.RETENTION_DRY_RUN?.trim().toLowerCase();
  if (dryRun && dryRun !== "true" && dryRun !== "false") {
    throw new Error(`RETENTION_DRY_RUN must be true or false; got "${env.RETENTION_DRY_RUN}"`);
  }
  return {
    payloadDays: days(env, "RETENTION_PAYLOAD_DAYS", RETENTION_DEFAULTS.payloadDays),
    auditDays: days(env, "RETENTION_AUDIT_DAYS", RETENTION_DEFAULTS.auditDays, AUDIT_DAYS_FLOOR),
    syncRunDays: days(env, "RETENTION_SYNC_RUN_DAYS", RETENTION_DEFAULTS.syncRunDays),
    dryRun: dryRun === "true",
  };
}

const DAY_MS = 86_400_000;

export function retentionCutoffs(config: RetentionConfig, now: Date): RetentionCutoffs {
  const before = (n: number) => new Date(now.getTime() - n * DAY_MS);
  return {
    payloadsBefore: before(config.payloadDays),
    auditBefore: before(config.auditDays),
    syncRunsBefore: before(config.syncRunDays),
  };
}

export interface RetentionReport {
  dry_run: boolean;
  organizations: number;
  /** Organizations whose pass failed; their rows are left for the next run. */
  failed: string[];
  totals: RetentionCounts;
}

const jsonLog: Log = (entry) => console.log(JSON.stringify(entry));

/**
 * One retention pass over every organization, each in its own tenant transaction. A failing organization is
 * logged and skipped; the pass then throws so the job is retried (each pass is idempotent). `organizationIds`
 * narrows the pass (tests); by default it covers every organization.
 */
export async function runRetention(
  db: Database,
  config: RetentionConfig,
  options: { now?: Date; log?: Log; organizationIds?: string[] } = {},
): Promise<RetentionReport> {
  const { now = new Date(), log = jsonLog } = options;
  const cutoffs = retentionCutoffs(config, now);
  const report: RetentionReport = {
    dry_run: config.dryRun,
    organizations: 0,
    failed: [],
    totals: { payloads_dropped: 0, audit_entries_pruned: 0, sync_runs_pruned: 0 },
  };
  for (const orgId of options.organizationIds ?? (await maintenanceOrganizationIds(db))) {
    report.organizations += 1;
    try {
      const counts = await withTenant(db, { orgId, userId: null }, (tx) =>
        applyRetention(tx, cutoffs, config.dryRun),
      );
      for (const key of Object.keys(counts) as (keyof RetentionCounts)[]) report.totals[key] += counts[key];
      if (counts.payloads_dropped + counts.audit_entries_pruned + counts.sync_runs_pruned > 0) {
        log({ msg: "retention applied", organization_id: orgId, dry_run: config.dryRun, ...counts });
      }
    } catch (err) {
      report.failed.push(orgId);
      log({ msg: "retention failed", organization_id: orgId, error: (err as Error).message });
    }
  }
  log({ msg: "retention done", ...report, cutoffs, failed: report.failed.length });
  if (report.failed.length > 0) {
    throw new Error(`retention failed for ${report.failed.length} organization(s)`);
  }
  return report;
}

/** Another scheduled job of the `maintenance` queue, e.g. the consistency pull (T-053). */
export interface MaintenanceJob {
  name: string;
  schedule: { pattern: string; tz: string };
  run: () => Promise<unknown>;
}

/**
 * Schedules the daily retention job (and any `others`) on the `maintenance` queue and starts the one worker that
 * runs them by name. The jobs carry no organization: each lists them and enters each tenant context itself.
 */
export async function startRetention(
  db: Database,
  connection: Redis,
  config: RetentionConfig = retentionConfig(),
  others: MaintenanceJob[] = [],
): Promise<{ close: () => Promise<void> }> {
  const queue = new Queue(QUEUES.maintenance, { connection });
  const jobs: MaintenanceJob[] = [
    { name: RETENTION_JOB, schedule: RETENTION_SCHEDULE, run: () => runRetention(db, config) },
    ...others,
  ];
  for (const job of jobs) {
    await queue.upsertJobScheduler(job.name, job.schedule, {
      name: job.name,
      opts: { attempts: 3, backoff: { type: "exponential", delay: 60_000 }, removeOnComplete: { count: 30 } },
    });
  }
  const worker = new Worker(
    QUEUES.maintenance,
    async (job) => {
      const known = jobs.find((j) => j.name === job.name);
      if (known) return known.run();
      throw new Error(`unknown maintenance job ${job.name}`);
    },
    { connection },
  );
  return {
    close: async () => {
      await worker.close();
      await queue.close();
    },
  };
}
