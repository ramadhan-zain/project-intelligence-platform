import { z } from "zod";
import { CanonicalDocument, CanonicalTask } from "./adapter/canonical.js";
import { ProjectSyncConfig } from "./adapter/project-sync.js";
import { ApiError } from "./api/errors.js";
import { ListQuery } from "./api/list.js";
import { CanonicalTaskStatus, DocumentCategory } from "./enums.js";
import { EVENT_TYPES, EventEnvelope } from "./events/envelope.js";
import { EVENT_PAYLOAD_SCHEMAS } from "./events/registry.js";
import { HealthResponse } from "./health.js";
import { McpReadToolInputs, McpWriteToolInputs } from "./mcp/tools.js";

/**
 * Every schema whose JSON Schema is snapshotted in packages/contracts/snapshots/.
 * Add an entry when a contract task (T-010, T-011, T-012, T-063) adds a schema.
 */
export const SNAPSHOT_SCHEMAS: Record<string, z.ZodType> = {
  "api-error": ApiError,
  "canonical-task-status": CanonicalTaskStatus,
  "document-category": DocumentCategory,
  "health-response": HealthResponse,
  "list-query": ListQuery,
  "event-envelope": EventEnvelope,
  "project-sync": ProjectSyncConfig,
  "canonical-task": CanonicalTask,
  "canonical-document": CanonicalDocument,
  "mcp-tools": McpReadToolInputs,
  "mcp-write-tools": McpWriteToolInputs,
  ...eventPayloadSnapshots(),
};

/** One snapshot per payload version: `event-payload.<event_type>.v<n>` (T-010). */
function eventPayloadSnapshots(): Record<string, z.ZodType> {
  const entries: Record<string, z.ZodType> = {};
  for (const type of EVENT_TYPES) {
    for (const [version, schema] of Object.entries(EVENT_PAYLOAD_SCHEMAS[type])) {
      entries[`event-payload.${type}.v${version}`] = schema;
    }
  }
  return entries;
}

export function toJsonSchema(schema: z.ZodType): unknown {
  return z.toJSONSchema(schema, { target: "draft-2020-12" });
}
