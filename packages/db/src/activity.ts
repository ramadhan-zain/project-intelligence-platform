// A project's activity timeline (T-036, FR-1.8, OQ-099, OQ-100): its events newest first, with the repository,
// the sync result and the platform task or document each one names. Events of a private document reach only
// its author (OQ-085).
import { type SQL, sql } from "drizzle-orm";
import type { TenantTransaction } from "./tenant.js";

export interface ActivityFilter {
  repositoryIds?: readonly string[];
  entityTypes?: readonly string[];
  sourceTypes?: readonly string[];
  /** Inclusive bounds on `occurred_at`. */
  from?: Date;
  to?: Date;
  /** Keyset position: entries strictly older than this one. */
  before?: { occurredAt: Date; id: string };
  limit?: number;
}

export interface ActivityEntry {
  id: string;
  occurredAt: Date;
  eventType: string;
  entityType: string;
  entityExternalId: string;
  sourceType: string;
  sourceName: string;
  repository: { id: string; externalId: string } | null;
  /** The platform task or document the event names, when there is one. */
  entity: { id: string; title: string } | null;
  payload: Record<string, unknown> | null;
  syncResult: { result: string; reason: string | null } | null;
}

const ids = (values: readonly string[]) =>
  sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );

/** One page of the project's timeline, newest first (`occurred_at`, then id). */
export async function listProjectActivity(
  tx: TenantTransaction,
  projectId: string,
  filter: ActivityFilter = {},
): Promise<ActivityEntry[]> {
  const conditions: SQL[] = [sql`e.project_id = ${projectId}`];
  if (filter.repositoryIds?.length) conditions.push(sql`e.repository_id in (${ids(filter.repositoryIds)})`);
  if (filter.entityTypes?.length) conditions.push(sql`e.entity_type in (${ids(filter.entityTypes)})`);
  if (filter.sourceTypes?.length) conditions.push(sql`e.source_type in (${ids(filter.sourceTypes)})`);
  if (filter.from) conditions.push(sql`e.occurred_at >= ${filter.from.toISOString()}`);
  if (filter.to) conditions.push(sql`e.occurred_at <= ${filter.to.toISOString()}`);
  if (filter.before) {
    conditions.push(
      sql`(e.occurred_at, e.id) < (${filter.before.occurredAt.toISOString()}::timestamptz, ${filter.before.id}::uuid)`,
    );
  }
  // A private document's events reach only its author (OQ-100).
  conditions.push(sql`(d.id is null or d.visibility <> 'private' or d.created_by = app.current_user_id())`);

  const rows = await tx.execute(sql`
    select e.id, e.occurred_at, e.event_type, e.entity_type, e.entity_external_id, e.source_type, e.source_name,
           e.payload, r.id as repository_id, r.external_id as repository_external_id,
           coalesce(t.id, d.id) as entity_id, coalesce(t.title, d.title) as entity_title,
           s.result as sync_result, s.reason as sync_reason
    from project_events e
    left join repositories r on r.id = e.repository_id
    left join sync_results s on s.event_id = e.id
    left join tasks t on e.entity_type = 'task' and t.project_id = e.project_id
      and t.source = coalesce(e.integration_id::text, 'platform') and t.external_id = e.entity_external_id
    left join documents d on e.entity_type = 'document' and d.project_id = e.project_id
      and d.source = coalesce(e.integration_id::text, 'platform') and d.external_id = e.entity_external_id
    where ${sql.join(conditions, sql` and `)}
    order by e.occurred_at desc, e.id desc
    limit ${filter.limit ?? 50}`);

  return (rows as unknown as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    occurredAt: new Date(r.occurred_at as string),
    eventType: r.event_type as string,
    entityType: r.entity_type as string,
    entityExternalId: r.entity_external_id as string,
    sourceType: r.source_type as string,
    sourceName: r.source_name as string,
    repository: r.repository_id
      ? { id: r.repository_id as string, externalId: r.repository_external_id as string }
      : null,
    entity: r.entity_id ? { id: r.entity_id as string, title: r.entity_title as string } : null,
    payload: (r.payload as Record<string, unknown> | null) ?? null,
    syncResult: r.sync_result
      ? { result: r.sync_result as string, reason: (r.sync_reason as string | null) ?? null }
      : null,
  }));
}
