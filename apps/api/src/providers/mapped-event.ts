// What every Git provider's webhook mapping yields (FR-4.3, FR-4.10): platform events before they are tied to an
// organization's integration, checked against their v1 payload schema before they are stored.
import { type EventEntityType, type EventType, payloadSchemaFor } from "@pip/contracts";

/** A platform event a delivery maps to, before it is tied to an organization's integration. */
export interface MappedEvent {
  eventType: EventType;
  entityType: EventEntityType;
  entityExternalId: string;
  /** `<delivery>` or `<delivery>:<suffix>`; at most 200 characters. */
  externalEventId: string;
  occurredAt: string;
  payload: Record<string, unknown>;
}

/** The events whose payload fails its v1 schema, with the first problem; such events are not stored. */
export function invalidPayloads(events: MappedEvent[]): { event: MappedEvent; problem: string }[] {
  return events.flatMap((event) => {
    const result = payloadSchemaFor(event.eventType, 1)?.safeParse(event.payload);
    if (!result || result.success) return [];
    const issue = result.error.issues[0];
    return [{ event, problem: `${issue?.path.join(".")}: ${issue?.message}` }];
  });
}
