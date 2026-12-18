// Event envelope v1 (docs/fsd/event-envelope-contract.md; FR-9.2, FR-9.15; OQ-105, OQ-106). The envelope is
// strict: an unknown top-level key is rejected. The payload is checked against the schema registered for
// `(event_type, schema_version)` by `Event` (registry.ts).
import { z } from "zod";

/** Event types of v1; `git.*` follow FR-4.3 and github-integration.md §Mapping (OQ-105). */
export const EVENT_TYPES = [
  "task.created",
  "task.updated",
  "task.deleted",
  "documentation.updated",
  "documentation.deleted",
  "decision.published",
  "progress.published",
  "implementation.summary",
  "git.repository_connected",
  "git.branch_created",
  "git.push",
  "git.commit_created",
  "git.pull_request",
  "git.release",
] as const;
export const EventType = z.enum(EVENT_TYPES);
export type EventType = z.infer<typeof EventType>;

/**
 * `source.type` a sender may use. The platform records its own events with `platform`, which intake never
 * accepts (OQ-106); `@pip/db` adds it to the stored values.
 */
export const EVENT_SOURCE_TYPES = [
  "repository_adapter",
  "git_provider",
  "agent",
  "cli",
  "manual",
  "external_service",
] as const;
export const EventSourceType = z.enum(EVENT_SOURCE_TYPES);
export type EventSourceType = z.infer<typeof EventSourceType>;

export const EVENT_ENTITY_TYPES = [
  "task",
  "document",
  "requirement",
  "decision",
  "pull_request",
  "commit",
  "branch",
  "release",
  "qa_result",
  "approval",
  "note",
] as const;
export const EventEntityType = z.enum(EVENT_ENTITY_TYPES);
export type EventEntityType = z.infer<typeof EventEntityType>;

/** Most envelopes one intake request carries (`{ "events": [...] }`). */
export const MAX_EVENT_BATCH = 100;

const SemVer = z
  .string()
  .max(100)
  .regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/, "expected a semantic version");

export const EventEnvelope = z
  .strictObject({
    /** Sender-unique; the dedup key is `(source.name, event_id)` within the integration (FR-9.6). */
    event_id: z.string().min(1).max(200),
    event_type: EventType,
    /** Payload schema version for this `event_type` (FR-9.15). */
    schema_version: z.int().min(1),
    organization_id: z.uuid(),
    project_id: z.uuid(),
    /** Required for `git.*` and for events from a repository adapter. */
    repository_id: z.uuid().nullable().optional(),
    source: z.strictObject({
      type: EventSourceType,
      name: z.string().min(1).max(200),
      /** Version of the adapter (FR-3.18). */
      adapter_version: SemVer.optional(),
    }),
    entity: z.strictObject({
      type: EventEntityType,
      external_id: z.string().min(1).max(200),
    }),
    /** When it happened at the source. */
    occurred_at: z.iso.datetime({ offset: true }),
    /** Per-entity monotonic counter at the source, for ordering (BR-005). */
    sequence: z.int().min(0).optional(),
    payload: z.record(z.string(), z.unknown()),
  })
  .superRefine((envelope, ctx) => {
    if (envelope.repository_id) return;
    if (envelope.event_type.startsWith("git.") || envelope.source.type === "repository_adapter") {
      ctx.addIssue({
        code: "custom",
        path: ["repository_id"],
        message: "repository_id is required for git.* events and events from a repository adapter",
      });
    }
  });
export type EventEnvelope = z.infer<typeof EventEnvelope>;
