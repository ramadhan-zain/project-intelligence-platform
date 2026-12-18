// Realtime project changes (T-038, FR-9.10, FR-9.13, FR-9.14; rest-api-contract.md §SSE, OQ-081–OQ-085).
// The writer of a change sends a `ProjectChangeNotice` over PostgreSQL NOTIFY; the API streams it as an SSE
// message (`event:` = the change type, `data:` = `ProjectChange`) to subscribers who may read it.
import { z } from "zod";
import { defineRoute } from "./route.js";

/** SSE `event:` names, each with the entity type its messages carry. */
export const CHANGE_ENTITY_TYPES = {
  "task.changed": "task",
  "pull_request.merged": "pull_request",
  "requirement.approved": "requirement",
  "document.published": "document",
  "qa.completed": "qa_result",
  "milestone.changed": "milestone",
} as const;
export type ChangeType = keyof typeof CHANGE_ENTITY_TYPES;
export const CHANGE_TYPES = Object.keys(CHANGE_ENTITY_TYPES) as [ChangeType, ...ChangeType[]];
export const ChangeType = z.enum(CHANGE_TYPES);

export type ChangeEntityType = (typeof CHANGE_ENTITY_TYPES)[ChangeType];
export const ChangeEntityType = z.enum(
  Object.values(CHANGE_ENTITY_TYPES) as [ChangeEntityType, ...ChangeEntityType[]],
);

/** What happened to the entity (OQ-082). */
export const CHANGE_KINDS = ["created", "updated", "deleted"] as const;
export const ChangeKind = z.enum(CHANGE_KINDS);
export type ChangeKind = z.infer<typeof ChangeKind>;

/** The `data` of one SSE message: identifiers only, never record contents (OQ-081). */
export const ProjectChange = z.object({
  entity_type: ChangeEntityType,
  entity_id: z.string().min(1).max(200),
  project_id: z.uuid(),
  change: ChangeKind,
  occurred_at: z.iso.datetime({ offset: true }),
});
export type ProjectChange = z.infer<typeof ProjectChange>;

/** One `project_changes` notification: the message and its change type, whose entity type must match. */
export const ProjectChangeNotice = ProjectChange.extend({ type: ChangeType }).refine(
  (n) => CHANGE_ENTITY_TYPES[n.type] === n.entity_type,
  { message: "entity_type does not match the change type", path: ["entity_type"] },
);
export type ProjectChangeNotice = z.infer<typeof ProjectChangeNotice>;

export const StreamProjectChangesQuery = z.object({ project_id: z.uuid() });

export const streamProjectChangesRoute = defineRoute({
  method: "GET",
  path: "/api/events/stream",
  operationId: "streamProjectChanges",
  summary:
    "Server-Sent Events: the project's changes the caller may read, `event:` = change type, `data:` = ProjectChange; heartbeat comment every 25 s (FR-9.13)",
  tag: "events",
  auth: "member",
  stream: true,
  query: StreamProjectChangesQuery,
  responses: { 200: ProjectChange },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const EVENT_ROUTES = [streamProjectChangesRoute] as const;
