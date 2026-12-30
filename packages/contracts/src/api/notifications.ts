// In-app notifications (T-086, FR-12.1, FR-12.2; OQ-026, OQ-170 – OQ-172). The caller's own notifications in one
// organization, newest first, with the unread count; marking them read; and the caller's settings: kinds turned
// off everywhere, and per project muted or kinds turned off. Any active member, about themselves only.
import { z } from "zod";
import { NotificationKind } from "../enums.js";
import { ListQuery } from "./list.js";
import { defineRoute } from "./route.js";

const Iso = z.iso.datetime({ offset: true });

export const Notification = z.object({
  id: z.uuid(),
  kind: NotificationKind,
  project: z.object({ id: z.uuid(), name: z.string() }),
  /** What it is about; open it with the entity's own route. */
  entity: z.object({
    type: z.enum(["task", "pull_request", "qa_result", "requirement", "approval", "milestone"]),
    id: z.uuid(),
    /** Its title when the notification was made. */
    title: z.string(),
  }),
  /** Kind-specific facts, e.g. `{ version }` of a requirement or `{ entity_type, entity_id }` of an approval. */
  detail: z.record(z.string(), z.unknown()),
  actor: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  occurred_at: Iso,
  read_at: Iso.nullable(),
});
export type Notification = z.infer<typeof Notification>;

export const ListNotificationsQuery = ListQuery.extend({
  organization_id: z.uuid(),
  /** `true`: unread only. */
  unread: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});
export type ListNotificationsQuery = z.infer<typeof ListNotificationsQuery>;

export const NotificationList = z.object({
  items: z.array(Notification),
  next_cursor: z.string().nullable(),
  total: z.number().int().nonnegative(),
  /** Unread notifications the caller may still see, whatever the filter. */
  unread: z.number().int().nonnegative(),
});
export type NotificationList = z.infer<typeof NotificationList>;

export const MarkNotificationsReadBody = z.object({
  organization_id: z.uuid(),
  /** Absent: every notification of the caller in the organization. */
  ids: z.array(z.uuid()).min(1).max(100).optional(),
});
export type MarkNotificationsReadBody = z.infer<typeof MarkNotificationsReadBody>;

export const NotificationSettings = z.object({
  /** Kinds the caller turned off in every project. */
  disabled_kinds: z.array(NotificationKind),
  /** Projects whose settings differ from the default. */
  projects: z.array(
    z.object({ project_id: z.uuid(), muted: z.boolean(), disabled_kinds: z.array(NotificationKind) }),
  ),
});
export type NotificationSettings = z.infer<typeof NotificationSettings>;

export const UpdateNotificationSettingsBody = z
  .object({
    organization_id: z.uuid(),
    /** Null or absent: the default for every project. */
    project_id: z.uuid().nullable().default(null),
    /** Only with a project: it sends the caller nothing. */
    muted: z.boolean().optional(),
    disabled_kinds: z.array(NotificationKind).max(8).optional(),
  })
  .refine((b) => b.muted !== undefined || b.disabled_kinds !== undefined, {
    message: "Give muted or disabled_kinds",
  })
  .refine((b) => b.muted === undefined || b.project_id !== null, {
    message: "Mute a project, not the organization",
    path: ["muted"],
  });
export type UpdateNotificationSettingsBody = z.infer<typeof UpdateNotificationSettingsBody>;

const OrgQuery = z.object({ organization_id: z.uuid() });

export const listNotificationsRoute = defineRoute({
  method: "GET",
  path: "/api/notifications",
  operationId: "listNotifications",
  summary: "The caller's notifications in the organization, newest first, with the unread count (FR-12.1)",
  tag: "notifications",
  auth: "member",
  query: ListNotificationsQuery,
  responses: { 200: NotificationList },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const markNotificationsReadRoute = defineRoute({
  method: "POST",
  path: "/api/notifications/read",
  operationId: "markNotificationsRead",
  summary: "Mark the caller's notifications read: those named, or all in the organization",
  tag: "notifications",
  auth: "member",
  body: MarkNotificationsReadBody,
  responses: {
    200: z.object({ updated: z.number().int().nonnegative(), unread: z.number().int().nonnegative() }),
  },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const getNotificationSettingsRoute = defineRoute({
  method: "GET",
  path: "/api/notification-settings",
  operationId: "getNotificationSettings",
  summary: "The caller's notification settings in the organization (FR-12.2)",
  tag: "notifications",
  auth: "member",
  query: OrgQuery,
  responses: { 200: NotificationSettings },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const updateNotificationSettingsRoute = defineRoute({
  method: "PUT",
  path: "/api/notification-settings",
  operationId: "updateNotificationSettings",
  summary: "Set the caller's default, or one project's settings: mute it or turn kinds off (FR-12.2)",
  tag: "notifications",
  auth: "member",
  body: UpdateNotificationSettingsBody,
  responses: { 200: NotificationSettings },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const NOTIFICATION_ROUTES = [
  listNotificationsRoute,
  markNotificationsReadRoute,
  getNotificationSettingsRoute,
  updateNotificationSettingsRoute,
] as const;
