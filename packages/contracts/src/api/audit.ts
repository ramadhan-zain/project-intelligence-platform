// The organization's audit log (T-039, FR-10.5, AC-30, OQ-030, OQ-080): owners and admins read it, newest first.
// Entries are written by the change they record; this API never writes, changes or deletes one.
import { z } from "zod";
import { AuditAction, AuditActorType } from "../enums.js";
import { ListQuery, listOf, repeated } from "./list.js";
import { defineRoute } from "./route.js";

const OrgParams = z.object({ orgId: z.uuid() });

export const AuditLogEntry = z.object({
  id: z.uuid(),
  action: AuditAction,
  /** `id` is null only for a `system` actor; `name` is null when no user has that id. */
  actor: z.object({ type: AuditActorType, id: z.uuid().nullable(), name: z.string().nullable() }),
  /** Null for an organization-level action. */
  project_id: z.uuid().nullable(),
  target_type: z.string(),
  target_id: z.string(),
  /** The target's audited fields before and after; null when there was none (a creation) or none is kept. */
  before: z.unknown().nullable(),
  after: z.unknown().nullable(),
  created_at: z.iso.datetime({ offset: true }),
});
export type AuditLogEntry = z.infer<typeof AuditLogEntry>;

export const ListAuditLogQuery = ListQuery.extend({
  action: repeated(AuditAction).optional(),
  actor_id: z.uuid().optional(),
  project_id: z.uuid().optional(),
  target_type: z.string().trim().min(1).max(100).optional(),
  target_id: z.string().trim().min(1).max(200).optional(),
  /** Inclusive bounds on `created_at`. */
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
}).refine((q) => q.from === undefined || q.to === undefined || Date.parse(q.from) <= Date.parse(q.to), {
  message: "from must not be after to",
  path: ["from"],
});
export type ListAuditLogQuery = z.infer<typeof ListAuditLogQuery>;

export const listAuditLogRoute = defineRoute({
  method: "GET",
  path: "/api/organizations/:orgId/audit-log",
  operationId: "listAuditLog",
  summary: "The organization's audit log, newest first (owner, admin; FR-10.5)",
  tag: "audit",
  auth: "member",
  params: OrgParams,
  query: ListAuditLogQuery,
  responses: { 200: listOf(AuditLogEntry) },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const AUDIT_ROUTES = [listAuditLogRoute] as const;
