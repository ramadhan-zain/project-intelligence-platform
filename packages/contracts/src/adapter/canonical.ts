// Canonical task and document (docs/fsd/adapter-contract.md §Canonical task, §Canonical document; FR-3.9 –
// FR-3.12). Written by T-010 as the payloads of `task.*` and `documentation.updated` (OQ-104); T-011 added the
// `.project-sync.yaml` schema (`project-sync.ts`) and froze the adapter contract at 1.0. Objects are loose:
// unknown keys are kept as received (OQ-106).
import { z } from "zod";
import { TaskPriority, TaskType } from "../api/tasks.js";
import {
  CanonicalTaskStatus,
  DocumentCategory,
  DocumentFormat,
  DocumentVisibility,
  toDocumentCategory,
} from "../enums.js";

/** A Git commit id: SHA-1 (40 hex) or SHA-256 (64 hex), lower case. */
export const CommitSha = z
  .string()
  .regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/, "expected a lower-case commit sha");

/** An id in the source system. */
export const ExternalId = z.string().min(1).max(200);

/** Where an entity lives at its source (FR-2.14): `type` names the source, `reference` locates the entity. */
export const SourceReference = z.looseObject({
  type: z.string().min(1).max(100),
  path: z.string().min(1).max(1000).optional(),
  reference: z.string().min(1).max(1000),
  url: z.url().optional(),
});
export type SourceReference = z.infer<typeof SourceReference>;

const Timestamp = z.iso.datetime({ offset: true });

export const CanonicalTask = z.looseObject({
  external_id: ExternalId,
  title: z.string().trim().min(1).max(500),
  description: z.string().max(50_000).nullable().optional(),
  status: CanonicalTaskStatus,
  /** The status value at the source, kept as metadata (FR-3.10). */
  original_status: z.string().max(200).optional(),
  priority: TaskPriority.nullable().optional(),
  type: TaskType.optional(),
  assignee: z.looseObject({ external_id: ExternalId.nullable() }).nullable().optional(),
  labels: z.array(z.string().trim().min(1).max(50)).max(30).optional(),
  source: SourceReference,
  relationships: z
    .looseObject({
      requirement_ids: z.array(ExternalId).max(500),
      parent_task_id: ExternalId.nullable().optional(),
    })
    .optional(),
  updated_at: Timestamp,
});
export type CanonicalTask = z.infer<typeof CanonicalTask>;

/** `task.updated`: only the fields that changed (event-envelope-contract.md). */
export const CanonicalTaskUpdate = CanonicalTask.partial();
export type CanonicalTaskUpdate = z.infer<typeof CanonicalTaskUpdate>;

/**
 * The platform assigns `version` on change, so sources do not send it (OQ-106). An unknown category arrives
 * already normalized to `custom` with `metadata.original_type` (FR-3.12).
 */
export const CanonicalDocument = z.looseObject({
  external_id: ExternalId,
  title: z.string().trim().min(1).max(500),
  type: DocumentCategory,
  format: DocumentFormat,
  content: z.string().max(5_000_000),
  source: z.looseObject({
    repository_id: z.uuid(),
    path: z.string().min(1).max(1000),
    branch: z.string().min(1).max(255),
    commit_sha: CommitSha,
  }),
  visibility: DocumentVisibility.optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  updated_at: Timestamp,
});
export type CanonicalDocument = z.infer<typeof CanonicalDocument>;

/**
 * A source's document category as the canonical document carries it: a known one as is, anything else as
 * `custom` with the source value in `metadata.original_type` (FR-3.12).
 */
export function normalizeDocumentCategory(value: string): {
  type: DocumentCategory;
  metadata?: { original_type: string };
} {
  const type = toDocumentCategory(value);
  return type === value ? { type } : { type, metadata: { original_type: value } };
}
