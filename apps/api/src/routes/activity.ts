// A project's activity timeline (T-036, FR-1.8, R-25, OQ-099, OQ-100). Reading needs `activity.read`; the sync
// result is shown to callers with `project.manage`. Pages use a keyset cursor, so new events do not shift them.
import { type ActivityEntry as ActivityBody, listActivityRoute } from "@pip/contracts";
import { type ActivityEntry, type Database, listProjectActivity, withTenant } from "@pip/db";
import { can } from "@pip/domain";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { requireProject } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";

export interface ActivityDeps {
  db: Database;
}

const encodeCursor = (e: ActivityEntry) =>
  Buffer.from(JSON.stringify([e.occurredAt.toISOString(), e.id])).toString("base64url");

function decodeCursor(cursor: string | undefined): { occurredAt: Date; id: string } | undefined {
  if (cursor === undefined) return undefined;
  try {
    const [at, id] = JSON.parse(Buffer.from(cursor, "base64url").toString()) as [string, string];
    const occurredAt = new Date(at);
    if (Number.isNaN(occurredAt.getTime()) || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error("bad cursor");
    return { occurredAt, id };
  } catch {
    throw new HttpError("validation_failed", "Invalid query", {
      issues: [{ field: "query.cursor", message: "Pass back next_cursor unchanged" }],
    });
  }
}

/** Who acted, from the event's source (OQ-099). */
function actorOf(e: ActivityEntry): ActivityBody["actor"] {
  if (e.sourceType === "agent") return { type: "agent", id: null, name: e.sourceName };
  if (e.sourceType === "manual" || e.sourceType === "cli")
    return { type: "user", id: null, name: e.sourceName };
  return { type: "system", id: null, name: e.sourceName };
}

function summaryOf(payload: Record<string, unknown> | null): string | null {
  const value = payload?.summary ?? payload?.title;
  return typeof value === "string" ? value : null;
}

function toActivityBody(e: ActivityEntry, showSync: boolean): ActivityBody {
  return {
    id: e.id,
    occurred_at: e.occurredAt.toISOString(),
    event_type: e.eventType,
    entity: {
      type: e.entityType,
      id: e.entity?.id ?? null,
      external_id: e.entityExternalId,
      title: e.entity?.title ?? null,
    },
    source: { type: e.sourceType as ActivityBody["source"]["type"], name: e.sourceName },
    repository: e.repository && {
      id: e.repository.id,
      name: e.repository.externalId.slice(e.repository.externalId.lastIndexOf("/") + 1),
    },
    actor: actorOf(e),
    summary: summaryOf(e.payload),
    sync_result:
      showSync && e.syncResult
        ? {
            result: e.syncResult.result as "applied" | "skipped" | "conflict" | "failed",
            reason: e.syncResult.reason,
          }
        : null,
  };
}

export function registerActivityRoutes(app: FastifyInstance, { db }: ActivityDeps): void {
  registerRoute(app, listActivityRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId, "activity.read");
    const before = decodeCursor(query.cursor);
    // One row more than the page tells whether an older page exists.
    const rows = await withTenant(db, { orgId: standing.orgId, userId: principal.userId }, (tx) =>
      listProjectActivity(tx, params.projectId, {
        repositoryIds: query.repository_id,
        entityTypes: query.entity_type,
        sourceTypes: query.source_type,
        from: query.from ? new Date(query.from) : undefined,
        to: query.to ? new Date(query.to) : undefined,
        before,
        limit: query.limit + 1,
      }),
    );
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    const showSync = can(standing.actor, "project.manage", standing.resource);
    return {
      items: page.map((e) => toActivityBody(e, showSync)),
      next_cursor: rows.length > query.limit && last ? encodeCursor(last) : null,
    };
  });
}
