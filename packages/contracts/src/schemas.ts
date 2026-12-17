import { z } from "zod";
import { ApiError } from "./api/errors.js";
import { ListQuery } from "./api/list.js";
import { CanonicalTaskStatus, DocumentCategory } from "./enums.js";
import { HealthResponse } from "./health.js";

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
};

export function toJsonSchema(schema: z.ZodType): unknown {
  return z.toJSONSchema(schema, { target: "draft-2020-12" });
}
