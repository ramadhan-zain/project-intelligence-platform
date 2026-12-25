// What the sync recovery pass reads (T-055, FR-3.20, AC-7, OQ-144), in one organization's tenant context: stored
// events that were never processed, and integrations whose initial sync never finished. Processing is idempotent
// per event (sync_results), so handing either back to the queue can never apply anything twice.
import { sql } from "drizzle-orm";
import type { TenantTransaction } from "./tenant.js";

export interface UnprocessedEvent {
  id: string;
  organizationId: string;
  projectId: string;
  /** Null: never handed to the queue (Redis was down at intake, OQ-119). */
  enqueuedAt: Date | null;
}

export interface UnprocessedEventFilter {
  /** Only events stored after this instant (the pass's look-back). */
  since: Date;
  /** An event never queued is pending from this instant back (leaves intake time to enqueue it). */
  unqueuedBefore: Date;
  /** A queued event without a result is presumed lost from this instant back (its job vanished from Redis). */
  queuedBefore: Date;
  limit?: number;
}

/** Events of the current organization with no sync result that are pending enqueue or presumed lost, oldest first. */
export async function listUnprocessedEvents(
  tx: TenantTransaction,
  filter: UnprocessedEventFilter,
): Promise<UnprocessedEvent[]> {
  const rows = (await tx.execute(sql`
    select e.id, e.organization_id, e.project_id, e.enqueued_at
    from project_events e
    where e.organization_id = app.current_org_id()
      and e.created_at >= ${filter.since.toISOString()}
      and not exists (select 1 from sync_results r where r.event_id = e.id)
      and ((e.enqueued_at is null and e.created_at < ${filter.unqueuedBefore.toISOString()})
        or e.enqueued_at < ${filter.queuedBefore.toISOString()})
    order by e.created_at, e.id
    limit ${filter.limit ?? 1000}`)) as unknown as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id as string,
    organizationId: r.organization_id as string,
    projectId: r.project_id as string,
    enqueuedAt: r.enqueued_at ? new Date(r.enqueued_at as string) : null,
  }));
}

/**
 * Integrations of the current organization still `pending` since before `before` with no sync run at all: their
 * initial sync job was lost (a finished or failed one leaves a run, OQ-132). Paused ones are left alone.
 */
export async function listStalledInitialSyncs(
  tx: TenantTransaction,
  before: Date,
): Promise<{ integrationId: string; projectId: string }[]> {
  const rows = (await tx.execute(sql`
    select i.id, i.project_id from repository_integrations i
    join repositories r on r.id = i.repository_id and r.removed_at is null
    where i.status = 'pending' and i.updated_at < ${before.toISOString()}
      and not exists (select 1 from sync_runs s where s.integration_id = i.id)
    order by i.created_at`)) as unknown as Record<string, unknown>[];
  return rows.map((r) => ({ integrationId: r.id as string, projectId: r.project_id as string }));
}
