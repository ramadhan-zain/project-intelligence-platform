// Payload schemas by `(event_type, schema_version)` (FR-9.15) and the full event check intake uses (T-037).
// A new payload version is a new entry; supported older versions stay (FR-9.15, T-057).
import { z } from "zod";
import { adapterVersionProblem } from "../adapter/compatibility.js";
import { EventEnvelope, type EventType, MAX_EVENT_BATCH } from "./envelope.js";
import {
  DecisionPublishedPayloadV1,
  DocumentationDeletedPayloadV1,
  DocumentationUpdatedPayloadV1,
  GitBranchCreatedPayloadV1,
  GitCommitCreatedPayloadV1,
  GitPullRequestPayloadV1,
  GitPushPayloadV1,
  GitReleasePayloadV1,
  GitRepositoryConnectedPayloadV1,
  ImplementationSummaryPayloadV1,
  ProgressPublishedPayloadV1,
  TaskCreatedPayloadV1,
  TaskDeletedPayloadV1,
  TaskUpdatedPayloadV1,
} from "./payloads.js";

export const EVENT_PAYLOAD_SCHEMAS: { readonly [T in EventType]: Readonly<Record<number, z.ZodType>> } = {
  "task.created": { 1: TaskCreatedPayloadV1 },
  "task.updated": { 1: TaskUpdatedPayloadV1 },
  "task.deleted": { 1: TaskDeletedPayloadV1 },
  "documentation.updated": { 1: DocumentationUpdatedPayloadV1 },
  "documentation.deleted": { 1: DocumentationDeletedPayloadV1 },
  "decision.published": { 1: DecisionPublishedPayloadV1 },
  "progress.published": { 1: ProgressPublishedPayloadV1 },
  "implementation.summary": { 1: ImplementationSummaryPayloadV1 },
  "git.repository_connected": { 1: GitRepositoryConnectedPayloadV1 },
  "git.branch_created": { 1: GitBranchCreatedPayloadV1 },
  "git.push": { 1: GitPushPayloadV1 },
  "git.commit_created": { 1: GitCommitCreatedPayloadV1 },
  "git.pull_request": { 1: GitPullRequestPayloadV1 },
  "git.release": { 1: GitReleasePayloadV1 },
};

/** Supported payload versions of an event type, ascending. */
export function supportedSchemaVersions(eventType: EventType): number[] {
  return Object.keys(EVENT_PAYLOAD_SCHEMAS[eventType])
    .map(Number)
    .sort((a, b) => a - b);
}

export function payloadSchemaFor(eventType: EventType, schemaVersion: number): z.ZodType | undefined {
  return EVENT_PAYLOAD_SCHEMAS[eventType][schemaVersion];
}

/** An envelope whose payload is valid for its `(event_type, schema_version)`. The payload stays as received. */
export const IntakeEvent = EventEnvelope.superRefine((event, ctx) => {
  // The payload is checked only for a valid envelope, so its issues never follow from a wrong envelope field.
  if (ctx.issues.length > 0) return;
  // A platform-distributed adapter this platform version does not accept (FR-3.21, OQ-123).
  const adapterProblem = adapterVersionProblem(event.source.name, event.source.adapter_version);
  if (adapterProblem) {
    ctx.addIssue({ code: "custom", path: ["source", "adapter_version"], message: adapterProblem });
    return;
  }
  const schema = payloadSchemaFor(event.event_type, event.schema_version);
  if (!schema) {
    const supported = supportedSchemaVersions(event.event_type).join(", ");
    ctx.addIssue({
      code: "custom",
      path: ["schema_version"],
      message: `unsupported schema_version ${event.schema_version} for ${event.event_type} (supported: ${supported})`,
    });
    return;
  }
  const result = schema.safeParse(event.payload);
  if (result.success) return;
  for (const issue of result.error.issues) {
    ctx.addIssue({ code: "custom", path: ["payload", ...issue.path], message: issue.message });
  }
});
export type IntakeEvent = z.infer<typeof IntakeEvent>;

/** `{ "events": [...] }`: up to `MAX_EVENT_BATCH` envelopes in one request. */
export const EventBatch = z.strictObject({ events: z.array(IntakeEvent).min(1).max(MAX_EVENT_BATCH) });

/** Body of `POST /api/integrations/events`: one envelope or a batch. */
export const EventIntakeBody = z.union([EventBatch, IntakeEvent]);

/**
 * Parses an intake body into its events. A body with an `events` key is a batch, anything else one envelope,
 * so issues name the fields of the form the sender used.
 */
export function parseEventIntakeBody(
  body: unknown,
): { success: true; data: IntakeEvent[] } | { success: false; error: z.ZodError } {
  if (typeof body === "object" && body !== null && !Array.isArray(body) && "events" in body) {
    const batch = EventBatch.safeParse(body);
    return batch.success
      ? { success: true, data: batch.data.events }
      : { success: false, error: batch.error };
  }
  const single = IntakeEvent.safeParse(body);
  return single.success ? { success: true, data: [single.data] } : { success: false, error: single.error };
}
