// Retention (T-056, NFR-14; OQ-023, OQ-135): the raw payload of an old event is dropped (its metadata, hash and
// sync result stay), old audit entries are pruned, and old sync runs are pruned except each integration's latest
// ones, which integration health reads. Document versions are kept. Everything runs in one organization's tenant
// context; `maintenanceOrganizationIds` is the only cross-organization read, and it answers ids alone.
import { sql } from "drizzle-orm";
import type { TenantTransaction } from "./tenant.js";
import type { Database } from "./types.js";

/** Sync runs kept per integration whatever their age: integration health reads the 10 latest (T-054). */
export const SYNC_RUNS_KEPT_PER_INTEGRATION = 10;

/** Rows older than these instants are past their retention period. */
export interface RetentionCutoffs {
  payloadsBefore: Date;
  auditBefore: Date;
  syncRunsBefore: Date;
}

/** What one organization's retention pass dropped, or would drop in a dry run. */
export interface RetentionCounts {
  payloads_dropped: number;
  audit_entries_pruned: number;
  sync_runs_pruned: number;
}

/** Every organization's id, for a maintenance job to enter each tenant context in turn. */
export async function maintenanceOrganizationIds(db: Database): Promise<string[]> {
  const rows = await db.execute(sql`select id from app.maintenance_organization_ids() as id`);
  return (rows as unknown as { id: string }[]).map((r) => r.id);
}

const count = (rows: unknown): number => Number((rows as { n: number | string }[])[0]?.n ?? 0);

/**
 * Applies the retention periods to the tenant's rows and answers the counts; with `dryRun` it only counts.
 * A payload an unreplayed dead letter still points at is kept, so the replay can apply it.
 */
export async function applyRetention(
  tx: TenantTransaction,
  cutoffs: RetentionCutoffs,
  dryRun: boolean,
): Promise<RetentionCounts> {
  const payloads = sql`project_events e
    where e.payload is not null and e.created_at < ${cutoffs.payloadsBefore.toISOString()}
      and not exists (select 1 from dead_letter_events d where d.event_id = e.id and d.replayed_at is null)`;
  const syncRuns = sql`(select id, row_number() over (partition by integration_id
      order by finished_at desc, created_at desc) as rank, finished_at from sync_runs) r
    where r.rank > ${SYNC_RUNS_KEPT_PER_INTEGRATION} and r.finished_at < ${cutoffs.syncRunsBefore.toISOString()}`;
  const auditBefore = cutoffs.auditBefore.toISOString();

  if (dryRun) {
    return {
      payloads_dropped: count(await tx.execute(sql`select count(*) as n from ${payloads}`)),
      audit_entries_pruned: count(
        await tx.execute(sql`select count(*) as n from audit_log where created_at < ${auditBefore}`),
      ),
      sync_runs_pruned: count(await tx.execute(sql`select count(*) as n from ${syncRuns}`)),
    };
  }
  return {
    payloads_dropped: count(
      await tx.execute(sql`with gone as (update project_events set payload = null where id in
        (select e.id from ${payloads}) returning 1) select count(*) as n from gone`),
    ),
    audit_entries_pruned: count(
      await tx.execute(sql`select app.prune_audit_log(${auditBefore}::timestamptz) as n`),
    ),
    sync_runs_pruned: count(
      await tx.execute(sql`with gone as (delete from sync_runs where id in (select r.id from ${syncRuns})
        returning 1) select count(*) as n from gone`),
    ),
  };
}
