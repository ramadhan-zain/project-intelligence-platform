// What processing an event leaves behind (T-051, FR-9.9, BR-006): one sync result per event, updated on
// replay (OQ-044), and one review row per conflicting field (OQ-111).
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { ProjectEvent } from "./events.js";
import type { IntegrationStatus } from "./repositories.js";
import { projectEvents, type SYNC_RESULTS, syncConflicts, syncResults } from "./schema/events.js";
import { repositoryIntegrations } from "./schema/tenancy.js";
import type { TenantTransaction } from "./tenant.js";

export type SyncResultValue = (typeof SYNC_RESULTS)[number];
export type SyncConflict = typeof syncConflicts.$inferSelect;

/** The stored event, or null when the current organization has none with this id. */
export async function getProjectEvent(tx: TenantTransaction, eventId: string): Promise<ProjectEvent | null> {
  const [event] = await tx.select().from(projectEvents).where(eq(projectEvents.id, eventId));
  return event ?? null;
}

/** The integration's repository and status, or null when the current organization has no such one. */
export async function getIntegration(
  tx: TenantTransaction,
  integrationId: string,
): Promise<{ id: string; repositoryId: string; status: IntegrationStatus } | null> {
  const [row] = await tx
    .select({
      id: repositoryIntegrations.id,
      repositoryId: repositoryIntegrations.repositoryId,
      status: repositoryIntegrations.status,
    })
    .from(repositoryIntegrations)
    .where(eq(repositoryIntegrations.id, integrationId));
  return row ? { ...row, status: row.status as IntegrationStatus } : null;
}

/** The integration's non-secret `configuration`, or null when the current organization has no such one. */
export async function getIntegrationConfiguration(
  tx: TenantTransaction,
  integrationId: string,
): Promise<unknown> {
  const [row] = await tx
    .select({ configuration: repositoryIntegrations.configuration })
    .from(repositoryIntegrations)
    .where(eq(repositoryIntegrations.id, integrationId));
  return row ? row.configuration : null;
}

/**
 * The event's sync result, or null while it has none. Holds a lock on the event until `tx` ends, so two runs
 * of one event (a job delivered twice, a replay) take turns and the second sees what the first recorded.
 */
export async function getSyncResult(
  tx: TenantTransaction,
  eventId: string,
): Promise<{ result: SyncResultValue; reason: string | null } | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${eventId}, 0))`);
  const [row] = await tx
    .select({ result: syncResults.result, reason: syncResults.reason })
    .from(syncResults)
    .where(eq(syncResults.eventId, eventId));
  return row ? { result: row.result as SyncResultValue, reason: row.reason } : null;
}

/** Sets the event's one sync result, replacing the outcome of an earlier run (FR-9.9, OQ-044). */
export async function recordSyncResult(
  tx: TenantTransaction,
  event: Pick<ProjectEvent, "id" | "projectId" | "organizationId">,
  result: SyncResultValue,
  reason: string | null,
): Promise<void> {
  const row = { result, reason: result === "applied" ? null : (reason ?? result) };
  await tx
    .insert(syncResults)
    .values({ organizationId: event.organizationId, projectId: event.projectId, eventId: event.id, ...row })
    .onConflictDoUpdate({ target: syncResults.eventId, set: { ...row, updatedAt: sql`now()` } });
}

export interface NewSyncConflict {
  entityId?: string | null;
  field: string;
  reason: string;
  owner: string | null;
  incoming: unknown;
  current: unknown;
}

/** Stores the event's conflicting fields for review; a field already stored for the event is kept as is. */
export async function recordConflicts(
  tx: TenantTransaction,
  event: Pick<ProjectEvent, "id" | "projectId" | "organizationId" | "entityType" | "entityExternalId">,
  conflicts: readonly NewSyncConflict[],
): Promise<void> {
  if (conflicts.length === 0) return;
  await tx
    .insert(syncConflicts)
    .values(
      conflicts.map((c) => ({
        organizationId: event.organizationId,
        projectId: event.projectId,
        eventId: event.id,
        entityType: event.entityType,
        entityExternalId: event.entityExternalId,
        entityId: c.entityId ?? null,
        field: c.field,
        reason: c.reason,
        owner: c.owner,
        // A JS null would become SQL null; the columns hold JSON `null` instead.
        incoming: sql`${JSON.stringify(c.incoming ?? null)}::jsonb`,
        current: sql`${JSON.stringify(c.current ?? null)}::jsonb`,
      })),
    )
    .onConflictDoNothing({ target: [syncConflicts.eventId, syncConflicts.field] });
}

export interface ConflictFilter {
  /** Include conflicts already resolved; default false. */
  resolved?: boolean;
  limit?: number;
}

/** The project's conflicts for review, newest first: open ones only unless `resolved` (BR-006). */
export async function listConflicts(
  tx: TenantTransaction,
  projectId: string,
  filter: ConflictFilter = {},
): Promise<SyncConflict[]> {
  return tx
    .select()
    .from(syncConflicts)
    .where(
      and(
        eq(syncConflicts.projectId, projectId),
        filter.resolved ? undefined : isNull(syncConflicts.resolvedAt),
      ),
    )
    .orderBy(desc(syncConflicts.createdAt), desc(syncConflicts.id))
    .limit(filter.limit ?? 100);
}
