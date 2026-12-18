// The organization's audit log (T-039, FR-10.5, AC-30, OQ-030, OQ-080): owners and admins read it (T-017
// `organization.manage`). Entries are written by `recordAudit` in the data layer, never here.
import { type AuditLogEntry, listAuditLogRoute } from "@pip/contracts";
import { type AuditRecord, type Database, listAuditEntries, withTenant } from "@pip/db";
import type { FastifyInstance } from "fastify";
import { decodeCursor, encodeCursor } from "../lib/http.js";
import { requireAdmin } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";

export interface AuditDeps {
  db: Database;
}

function toAuditBody(entry: AuditRecord): AuditLogEntry {
  return {
    id: entry.id,
    action: entry.action,
    actor: entry.actor,
    project_id: entry.projectId,
    target_type: entry.targetType,
    target_id: entry.targetId,
    before: entry.before,
    after: entry.after,
    created_at: entry.createdAt.toISOString(),
  };
}

export function registerAuditRoutes(app: FastifyInstance, { db }: AuditDeps): void {
  registerRoute(app, listAuditLogRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    await requireAdmin(db, principal, params.orgId, "Only owners and admins read the audit log");
    const offset = decodeCursor(query.cursor);
    const { items, hasMore } = await withTenant(db, { orgId: params.orgId, userId: principal.userId }, (tx) =>
      listAuditEntries(tx, {
        actions: query.action,
        actorId: query.actor_id,
        projectId: query.project_id,
        targetType: query.target_type,
        targetId: query.target_id,
        from: query.from ? new Date(query.from) : undefined,
        to: query.to ? new Date(query.to) : undefined,
        offset,
        limit: query.limit,
      }),
    );
    return {
      items: items.map(toAuditBody),
      next_cursor: hasMore ? encodeCursor(offset + items.length) : null,
    };
  });
}
