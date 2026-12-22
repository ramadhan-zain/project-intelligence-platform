// Sync conflict review (T-121, BR-006, FR-9.9, OQ-111, OQ-124). Listing and resolving need `project.manage`;
// a project the caller may not read is 404. Pages use a keyset cursor, newest first.
import { listConflictsRoute, resolveConflictRoute, type SyncConflictEntry } from "@pip/contracts";
import { type Database, listConflicts, resolveConflict, type SyncConflict, withTenant } from "@pip/db";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { requireProject } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";

export interface ConflictDeps {
  db: Database;
}

const REFUSAL = "Only owners, admins and the project's managers review sync conflicts";

const encodeCursor = (c: SyncConflict) =>
  Buffer.from(JSON.stringify([c.createdAt.toISOString(), c.id])).toString("base64url");

function decodeCursor(cursor: string | undefined): { createdAt: Date; id: string } | undefined {
  if (cursor === undefined) return undefined;
  try {
    const [at, id] = JSON.parse(Buffer.from(cursor, "base64url").toString()) as [string, string];
    const createdAt = new Date(at);
    if (Number.isNaN(createdAt.getTime()) || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error("bad cursor");
    return { createdAt, id };
  } catch {
    throw new HttpError("validation_failed", "Invalid query", {
      issues: [{ field: "query.cursor", message: "Pass back next_cursor unchanged" }],
    });
  }
}

function toEntry(c: SyncConflict): SyncConflictEntry {
  return {
    id: c.id,
    event_id: c.eventId,
    entity: { type: c.entityType, id: c.entityId, external_id: c.entityExternalId },
    field: c.field,
    reason: c.reason,
    owner: c.owner,
    incoming: c.incoming,
    current: c.current,
    created_at: c.createdAt.toISOString(),
    resolved_at: c.resolvedAt?.toISOString() ?? null,
    resolved_by: c.resolvedBy,
  };
}

export function registerConflictRoutes(app: FastifyInstance, { db }: ConflictDeps): void {
  registerRoute(app, listConflictsRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId, "project.manage", REFUSAL);
    const before = decodeCursor(query.cursor);
    // One row more than the page tells whether an older page exists.
    const rows = await withTenant(db, { orgId: standing.orgId, userId: principal.userId }, (tx) =>
      listConflicts(tx, params.projectId, { resolved: query.resolved, before, limit: query.limit + 1 }),
    );
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toEntry),
      next_cursor: rows.length > query.limit && last ? encodeCursor(last) : null,
    };
  });

  registerRoute(app, resolveConflictRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId, "project.manage", REFUSAL);
    const conflict = await withTenant(db, { orgId: standing.orgId, userId: principal.userId }, (tx) =>
      resolveConflict(tx, params.projectId, params.conflictId),
    );
    if (!conflict) throw new HttpError("not_found", "Conflict not found");
    return toEntry(conflict);
  });
}
