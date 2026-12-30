// In-app notifications (T-086, FR-12.1, FR-12.2; OQ-026, OQ-170 – OQ-172): the caller's own, in an organization
// they are an active member of; an API token only in its own organization (OQ-137). The notifications job makes
// them; these routes read them, mark them read and keep the caller's settings.
import {
  getNotificationSettingsRoute,
  listNotificationsRoute,
  markNotificationsReadRoute,
  type Notification,
  type NotificationSettings as NotificationSettingsBody,
  updateNotificationSettingsRoute,
} from "@pip/contracts";
import {
  type Database,
  getNotificationSettings,
  listNotifications,
  markNotificationsRead,
  type NotificationRecord,
  type NotificationSettings,
  readableProjectIds,
  setNotificationSettings,
  withTenant,
} from "@pip/db";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { decodeCursor, nextCursor } from "../lib/http.js";
import { requireMember } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";

export interface NotificationDeps {
  db: Database;
}

async function member(db: Database, principal: Principal, orgId: string) {
  if (principal.token && principal.token.organizationId !== orgId) {
    throw new HttpError("not_found", "Organization not found");
  }
  await requireMember(db, principal, orgId);
  return { orgId, userId: principal.userId };
}

const toBody = (n: NotificationRecord): Notification => ({
  id: n.id,
  kind: n.kind,
  project: n.project,
  entity: { type: n.entityType as Notification["entity"]["type"], id: n.entityId, title: n.title },
  detail: n.detail,
  actor: n.actor,
  occurred_at: n.occurredAt.toISOString(),
  read_at: n.readAt ? n.readAt.toISOString() : null,
});

const toSettings = (s: NotificationSettings): NotificationSettingsBody => ({
  disabled_kinds: s.disabledKinds,
  projects: s.projects.map((p) => ({
    project_id: p.projectId,
    muted: p.muted,
    disabled_kinds: p.disabledKinds,
  })),
});

export function registerNotificationRoutes(app: FastifyInstance, { db }: NotificationDeps): void {
  registerRoute(app, listNotificationsRoute, async ({ query, req }) => {
    const principal = req.principal as Principal;
    const ctx = await member(db, principal, query.organization_id);
    const offset = decodeCursor(query.cursor);
    const page = await withTenant(db, ctx, (tx) =>
      listNotifications(tx, principal.userId, { unread: query.unread, offset, limit: query.limit }),
    );
    return {
      items: page.items.map(toBody),
      next_cursor: nextCursor(offset, page.items.length, page.total),
      total: page.total,
      unread: page.unread,
    };
  });

  registerRoute(app, markNotificationsReadRoute, async ({ body, req }) => {
    const principal = req.principal as Principal;
    const ctx = await member(db, principal, body.organization_id);
    return withTenant(db, ctx, async (tx) => {
      const updated = await markNotificationsRead(tx, principal.userId, body.ids ?? "all");
      const { unread } = await listNotifications(tx, principal.userId, { offset: 0, limit: 1 });
      return { updated, unread };
    });
  });

  registerRoute(app, getNotificationSettingsRoute, async ({ query, req }) => {
    const principal = req.principal as Principal;
    const ctx = await member(db, principal, query.organization_id);
    return toSettings(await withTenant(db, ctx, (tx) => getNotificationSettings(tx, principal.userId)));
  });

  registerRoute(app, updateNotificationSettingsRoute, async ({ body, req }) => {
    const principal = req.principal as Principal;
    const ctx = await member(db, principal, body.organization_id);
    return withTenant(db, ctx, async (tx) => {
      if (body.project_id && !(await readableProjectIds(tx, principal.userId)).includes(body.project_id)) {
        throw new HttpError("not_found", "Project not found", {
          issues: [{ field: "body.project_id", message: "Not a project you read" }],
        });
      }
      await setNotificationSettings(tx, principal.userId, body.project_id, {
        muted: body.muted,
        disabledKinds: body.disabled_kinds,
      });
      return toSettings(await getNotificationSettings(tx, principal.userId));
    });
  });
}
