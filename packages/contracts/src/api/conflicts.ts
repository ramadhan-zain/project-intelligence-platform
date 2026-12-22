// Sync conflict review (T-121, BR-006, FR-9.9, OQ-111, OQ-124). The event processor keeps one row per field it did
// not apply; project managers list them and mark each one resolved. Resolving records who looked at it and is
// audited; it never changes the stored value.
import { z } from "zod";
import { LIST_LIMIT_DEFAULT, LIST_LIMIT_MAX, listOf } from "./list.js";
import { defineRoute } from "./route.js";

const ProjectParams = z.object({ projectId: z.uuid() });
const ConflictParams = z.object({ projectId: z.uuid(), conflictId: z.uuid() });

export const SyncConflictEntry = z.object({
  id: z.uuid(),
  /** The event whose field was not applied. */
  event_id: z.uuid(),
  entity: z.object({ type: z.string(), id: z.uuid().nullable(), external_id: z.string() }),
  /** Field of the canonical payload. */
  field: z.string(),
  /** Why the processor did not apply it: `not_owner`, `same_order`, `no_authority`. */
  reason: z.string(),
  /** The rule that owns the field; null when there is none. */
  owner: z.string().nullable(),
  /** The value the event carried, and the stored value it did not replace. */
  incoming: z.unknown(),
  current: z.unknown(),
  created_at: z.iso.datetime({ offset: true }),
  resolved_at: z.iso.datetime({ offset: true }).nullable(),
  resolved_by: z.uuid().nullable(),
});
export type SyncConflictEntry = z.infer<typeof SyncConflictEntry>;

export const ListConflictsQuery = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(LIST_LIMIT_MAX).default(LIST_LIMIT_DEFAULT),
  /** `true` lists resolved conflicts too; default open ones only. */
  resolved: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});
export type ListConflictsQuery = z.infer<typeof ListConflictsQuery>;

export const listConflictsRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/conflicts",
  operationId: "listConflicts",
  summary:
    "The project's sync conflicts, newest first, open ones unless ?resolved=true (project managers; BR-006)",
  tag: "conflicts",
  auth: "member",
  params: ProjectParams,
  query: ListConflictsQuery,
  responses: { 200: listOf(SyncConflictEntry) },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const resolveConflictRoute = defineRoute({
  method: "POST",
  path: "/api/projects/:projectId/conflicts/:conflictId/resolve",
  operationId: "resolveConflict",
  summary:
    "Mark a sync conflict resolved; audited, the stored value is not changed (project managers; BR-006)",
  tag: "conflicts",
  auth: "member",
  params: ConflictParams,
  responses: { 200: SyncConflictEntry },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const CONFLICT_ROUTES = [listConflictsRoute, resolveConflictRoute] as const;
