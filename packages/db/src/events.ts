import { createHash, randomUUID } from "node:crypto";
import { projectEvents } from "./schema/events.js";
import type { TenantTransaction } from "./tenant.js";

export type ProjectEvent = typeof projectEvents.$inferSelect;
type EventInsert = typeof projectEvents.$inferInsert;
export type NewProjectEvent = Omit<
  EventInsert,
  "id" | "externalEventId" | "payload" | "payloadSha256" | "enqueuedAt" | "createdAt"
> & {
  /** Required for an event that came through an integration; generated otherwise (OQ-044). */
  externalEventId?: string;
  payload: Record<string, unknown>;
  /** The request body (or the part of it) the event was received in, before parsing. */
  rawText: string | Uint8Array;
};

export interface RecordedEvents {
  stored: ProjectEvent[];
  /** `external_event_id` of each event already known or repeated within `events`. */
  duplicates: string[];
}

/** Stores events once per (integration, source name, external event id) and reports the rest as duplicates (FR-9.6). */
export async function recordEvents(
  tx: TenantTransaction,
  events: NewProjectEvent[],
): Promise<RecordedEvents> {
  const rows = new Map<string, EventInsert>();
  const keys: { key: string; externalEventId: string }[] = [];
  for (const { rawText, ...event } of events) {
    if (event.integrationId != null && event.externalEventId === undefined) {
      throw new TypeError("externalEventId is required for an event from an integration");
    }
    const externalEventId = event.externalEventId ?? randomUUID();
    // As in the unique key, an event without an integration equals no other.
    const key = event.integrationId
      ? JSON.stringify([event.integrationId, event.sourceName, externalEventId])
      : randomUUID();
    keys.push({ key, externalEventId });
    if (!rows.has(key)) {
      const payloadSha256 = createHash("sha256").update(rawText).digest("hex");
      rows.set(key, { ...event, externalEventId, payloadSha256, id: randomUUID() });
    }
  }
  if (rows.size === 0) return { stored: [], duplicates: [] };

  // One insert order for every batch, so concurrent batches cannot deadlock on the unique key.
  const values = [...rows].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row);
  const inserted = await tx
    .insert(projectEvents)
    .values(values)
    .onConflictDoNothing({
      target: [projectEvents.integrationId, projectEvents.sourceName, projectEvents.externalEventId],
    })
    .returning();

  const byId = new Map(inserted.map((e) => [e.id, e]));
  const result: RecordedEvents = { stored: [], duplicates: [] };
  for (const { key, externalEventId } of keys) {
    const id = rows.get(key)?.id ?? "";
    const event = byId.get(id);
    if (event) result.stored.push(event);
    else result.duplicates.push(externalEventId);
    byId.delete(id);
  }
  return result;
}
