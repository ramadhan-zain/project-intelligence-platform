// A project's activity timeline (T-036, FR-1.8, R-25, OQ-099, OQ-100). Anyone who may read the project reads it,
// newest first; events of a private document reach only its author; `sync_result` only for project managers.
import { z } from "zod";
import { AuditActorType } from "../enums.js";
import { LIST_LIMIT_DEFAULT, LIST_LIMIT_MAX, listOf, repeated } from "./list.js";
import { defineRoute } from "./route.js";

const ProjectParams = z.object({ projectId: z.uuid() });

/** `source.type` of the event envelope, plus `platform`. */
export const ACTIVITY_SOURCE_TYPES = [
  "repository_adapter",
  "git_provider",
  "agent",
  "cli",
  "manual",
  "external_service",
  "platform",
] as const;
export const ActivitySourceType = z.enum(ACTIVITY_SOURCE_TYPES);

export const ActivityEntry = z.object({
  /** The event id. */
  id: z.uuid(),
  occurred_at: z.iso.datetime({ offset: true }),
  event_type: z.string(),
  /** `id` and `title` when the platform holds the task or document the event names (OQ-099). */
  entity: z.object({
    type: z.string(),
    id: z.uuid().nullable(),
    external_id: z.string(),
    title: z.string().nullable(),
  }),
  source: z.object({ type: ActivitySourceType, name: z.string() }),
  repository: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  /** Derived from the source (OQ-099); `id` null until events carry a user. */
  actor: z.object({ type: AuditActorType, id: z.uuid().nullable(), name: z.string() }),
  /** The payload's `summary` or `title`, else null. */
  summary: z.string().nullable(),
  /** Null for callers without `project.manage`, and for an event not processed yet (OQ-100). */
  sync_result: z
    .object({ result: z.enum(["applied", "skipped", "conflict", "failed"]), reason: z.string().nullable() })
    .nullable(),
});
export type ActivityEntry = z.infer<typeof ActivityEntry>;

export const ListActivityQuery = z
  .object({
    cursor: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(LIST_LIMIT_MAX).default(LIST_LIMIT_DEFAULT),
    repository_id: repeated(z.uuid()).optional(),
    entity_type: repeated(z.string().trim().min(1).max(50)).optional(),
    source_type: repeated(ActivitySourceType).optional(),
    /** Inclusive bounds on `occurred_at`. */
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((q) => q.from === undefined || q.to === undefined || Date.parse(q.from) <= Date.parse(q.to), {
    message: "from must not be after to",
    path: ["from"],
  });
export type ListActivityQuery = z.infer<typeof ListActivityQuery>;

export const listActivityRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/activity",
  operationId: "listActivity",
  summary: "The project's events, newest first, with keyset cursor (anyone who may read the project; FR-1.8)",
  tag: "activity",
  auth: "member",
  params: ProjectParams,
  query: ListActivityQuery,
  responses: { 200: listOf(ActivityEntry) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const ACTIVITY_ROUTES = [listActivityRoute] as const;
