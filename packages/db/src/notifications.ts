// In-app notifications (T-086, FR-12.1, FR-12.2; OQ-026, OQ-170 – OQ-172). `deriveNotifications` runs in an
// organization's system tenant context (the notifications job) and turns what changed in a time window into one
// notification per recipient, from records the platform keeps anyway; a rerun over the same window adds nothing
// (`notifications_user_source_key`). Recipients follow OQ-150; they must read the project when the notification is
// made, never get one for their own change, and get nothing for a project they muted or a kind they turned off
// (OQ-171). The
// read functions run as the recipient and filter on them explicitly.
import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { notificationCursors, notificationPreferences, notifications } from "./schema/notifications.js";
import { projects, users } from "./schema/tenancy.js";
import type { TenantTransaction } from "./tenant.js";

export type NotificationKindValue =
  | "task_assigned"
  | "task_completed"
  | "task_blocked"
  | "pull_request_merged"
  | "qa_failed"
  | "requirement_changed"
  | "approval_pending"
  | "milestone_changed";

/** How far back each pass reads before its cursor, for changes committed after a later one started (OQ-172). */
export const NOTIFICATION_OVERLAP_MS = 5 * 60_000;

/**
 * Who hears of what (OQ-150, OQ-170), as one `insert … select`. Each branch yields candidate rows `(project_id, user_id,
 * kind, entity_type, entity_id, title, detail, actor_id, source_key, occurred_at)` for records written in
 * `(since, until]`; the final select keeps recipients who read the project, drops the actor and the muted.
 */
const DERIVE = (sinceAt: Date, untilAt: Date) => {
  const since = sinceAt.toISOString();
  const until = untilAt.toISOString();
  return sql`
  with
  managers as (
    select project_id, user_id from project_members
    where organization_id = app.current_org_id() and role = 'manager'
  ),
  candidates as (
    -- A task assigned to someone (a new assignee); an initial import from a source is not news.
    select v.project_id, (v.snapshot->>'assigneeId')::uuid as user_id, 'task_assigned'::text as kind,
      'task'::text as entity_type, v.task_id as entity_id, v.snapshot->>'title' as title,
      jsonb_build_object('version', v.version) as detail, v.changed_by as actor_id,
      'task_versions:' || v.id as source_key, v.created_at as occurred_at
    from task_versions v
    where v.organization_id = app.current_org_id()
      and v.created_at > ${since}::timestamptz and v.created_at <= ${until}::timestamptz
      and 'assigneeId' = any(v.changed_fields) and v.snapshot->>'assigneeId' is not null
      and not (v.version = 1 and v.via = 'source')

    union all
    -- A task done (its author and the managers) or blocked (its assignee and the managers).
    select v.project_id, r.user_id,
      case when v.status = 'done' then 'task_completed' else 'task_blocked' end,
      'task', v.task_id, v.snapshot->>'title', jsonb_build_object('version', v.version, 'status', v.status),
      v.changed_by, 'task_versions:' || v.id, v.created_at
    from task_versions v
    cross join lateral (
      -- Completed: the task's author (who made version 1); blocked: its assignee. Both: the managers.
      select case when v.status = 'done'
          then (select f.changed_by from task_versions f where f.task_id = v.task_id and f.version = 1)
          else (v.snapshot->>'assigneeId')::uuid end as user_id
      union select m.user_id from managers m where m.project_id = v.project_id
    ) r
    where v.organization_id = app.current_org_id()
      and v.created_at > ${since}::timestamptz and v.created_at <= ${until}::timestamptz
      and v.version > 1 and 'status' = any(v.changed_fields) and v.status in ('done', 'blocked')

    union all
    -- A pull request merged: assignees of its linked tasks. A merge older than a day,
    -- recorded only now by a first sync, is history rather than news.
    select h.project_id, r.user_id, 'pull_request_merged', 'pull_request', h.pull_request_id, pr.title,
      jsonb_build_object('number', pr.number), null::uuid, 'pull_request_merged:' || h.pull_request_id,
      h.occurred_at
    from pull_request_status_history h
    join pull_requests pr on pr.id = h.pull_request_id
    cross join lateral (
      select t.assignee_id as user_id from task_pull_requests tp join tasks t on t.id = tp.task_id
      where tp.pull_request_id = h.pull_request_id and not tp.suppressed
    ) r
    where h.organization_id = app.current_org_id() and h.status = 'merged'
      and h.created_at > ${since}::timestamptz and h.created_at <= ${until}::timestamptz
      and h.occurred_at > ${since}::timestamptz - interval '1 day'

    union all
    -- A failed QA result: the tested task's assignee and the project's QA members.
    select q.project_id, r.user_id, 'qa_failed', 'qa_result', q.id, q.title,
      jsonb_build_object('task_id', q.task_id, 'requirement_id', q.requirement_id), q.tester_id,
      'qa_results:' || q.id, coalesce(q.tested_at, q.updated_at)
    from qa_results q
    cross join lateral (
      select t.assignee_id as user_id from tasks t where t.id = q.task_id
      union select pm.user_id from project_members pm where pm.project_id = q.project_id and pm.role = 'qa'
    ) r
    where q.organization_id = app.current_org_id() and q.result = 'failed'
      and q.updated_at > ${since}::timestamptz and q.updated_at <= ${until}::timestamptz

    union all
    -- A requirement changed (a new version): every project member (all of them read requirements).
    select rv.project_id, r.user_id, 'requirement_changed', 'requirement', rv.requirement_id,
      req.code || ' ' || rv.title, jsonb_build_object('version', rv.version, 'code', req.code), rv.changed_by,
      'requirement_versions:' || rv.id, rv.created_at
    from requirement_versions rv
    join requirements req on req.id = rv.requirement_id
    join project_members r on r.project_id = rv.project_id and r.role <> 'client'
    where rv.organization_id = app.current_org_id() and rv.version > 1
      and rv.created_at > ${since}::timestamptz and rv.created_at <= ${until}::timestamptz

    union all
    -- An approval asked of the organization: its approver when named, else the project members who may decide it
    -- (managers; designers for a design reference).
    select a.project_id, r.user_id, 'approval_pending', 'approval', a.id,
      coalesce(
        (select q.code || ' ' || q.title from requirements q where q.id = a.entity_id),
        (select c.code || ' ' || c.title from change_requests c where c.id = a.entity_id),
        (select d.title from design_references d where d.id = a.entity_id),
        initcap(replace(a.entity_type, '_', ' '))
      ),
      jsonb_build_object('entity_type', a.entity_type, 'entity_id', a.entity_id), a.requested_by,
      'approvals:' || a.id, a.created_at
    from approvals a
    cross join lateral (
      select a.approver_id as user_id where a.approver_id is not null
      union select m.user_id from managers m where m.project_id = a.project_id and a.approver_id is null
      union select pm.user_id from project_members pm
      where pm.project_id = a.project_id and pm.role = 'designer' and a.entity_type = 'design_reference'
        and a.approver_id is null
    ) r
    where a.organization_id = app.current_org_id() and a.status = 'pending' and a.approval_type = 'internal'
      and a.created_at > ${since}::timestamptz and a.created_at <= ${until}::timestamptz

    union all
    -- A milestone changed: every member of the project.
    select ms.project_id, pm.user_id, 'milestone_changed', 'milestone', ms.id, ms.name,
      jsonb_build_object('version', ms.version, 'status', ms.status, 'target_date', ms.target_date), null::uuid,
      'milestones:' || ms.id || ':' || ms.version, ms.updated_at
    from milestones ms
    join project_members pm on pm.project_id = ms.project_id and pm.role <> 'client'
    where ms.organization_id = app.current_org_id() and ms.version > 1
      and ms.updated_at > ${since}::timestamptz and ms.updated_at <= ${until}::timestamptz
  ),
  readers as (
    -- Who reads each project now (OQ-051): owners and admins, project members, every member of an open project.
    select p.id as project_id, m.user_id
    from projects p
    join organization_members m on m.organization_id = p.organization_id and m.status = 'active'
    where p.organization_id = app.current_org_id()
      and (m.role in ('owner', 'admin') or p.visibility = 'organization'
        or exists (select 1 from project_members pm
                   where pm.project_id = p.id and pm.user_id = m.user_id and pm.role <> 'client'))
  )
  insert into notifications (organization_id, project_id, user_id, kind, entity_type, entity_id, title, detail,
    actor_id, source_key, occurred_at, suppressed)
  select distinct on (c.user_id, c.source_key) app.current_org_id(), c.project_id, c.user_id, c.kind,
    c.entity_type, c.entity_id, coalesce(c.title, ''), c.detail, c.actor_id, c.source_key, c.occurred_at,
    exists (
      select 1 from notification_preferences np
      where np.organization_id = app.current_org_id() and np.user_id = c.user_id
        and ((np.project_id = c.project_id and np.muted)
          or ((np.project_id is null or np.project_id = c.project_id) and c.kind = any(np.disabled_kinds)))
    )
  from candidates c
  join readers rd on rd.project_id = c.project_id and rd.user_id = c.user_id
  where c.user_id is not null and c.user_id is distinct from c.actor_id
  on conflict (user_id, source_key) do nothing
  returning suppressed`;
};

/**
 * Makes the current organization's notifications for what changed since its cursor (less the overlap) up to
 * `until`, then moves the cursor. The first pass reads only the overlap before `until`: history from before
 * notifications existed is not news. Returns how many were made.
 */
export async function deriveNotifications(tx: TenantTransaction, until: Date): Promise<number> {
  const [cursor] = await tx
    .select({ scannedUntil: notificationCursors.scannedUntil })
    .from(notificationCursors)
    .where(eq(notificationCursors.organizationId, sql`app.current_org_id()`));
  const from = cursor && cursor.scannedUntil < until ? cursor.scannedUntil : until;
  const since = new Date(from.getTime() - NOTIFICATION_OVERLAP_MS);
  const made = (await tx.execute(DERIVE(since, until))) as unknown as { suppressed: boolean }[];
  await tx
    .insert(notificationCursors)
    .values({ organizationId: sql`app.current_org_id()`, scannedUntil: until })
    .onConflictDoUpdate({
      target: notificationCursors.organizationId,
      set: {
        scannedUntil: sql`greatest(${notificationCursors.scannedUntil}, excluded.scanned_until)`,
        updatedAt: sql`now()`,
      },
    });
  return made.filter((r) => !r.suppressed).length;
}

// ---------------------------------------------------------------------------------------------------------
// The recipient's own

export interface NotificationRecord {
  id: string;
  kind: NotificationKindValue;
  project: { id: string; name: string };
  entityType: string;
  entityId: string;
  title: string;
  detail: Record<string, unknown>;
  actor: { id: string; name: string } | null;
  occurredAt: Date;
  readAt: Date | null;
}

const mine = (userId: string) =>
  and(
    eq(notifications.organizationId, sql`app.current_org_id()`),
    eq(notifications.userId, userId),
    eq(notifications.suppressed, false),
  );

/** Projects of the current organization the user reads now (OQ-051); `client` project roles grant nothing. */
export async function readableProjectIds(tx: TenantTransaction, userId: string): Promise<string[]> {
  const rows = await tx.execute(sql`
    select p.id from projects p
    join organization_members m on m.organization_id = p.organization_id and m.status = 'active'
      and m.user_id = ${userId}
    where p.organization_id = app.current_org_id()
      and (m.role in ('owner', 'admin') or p.visibility = 'organization'
        or exists (select 1 from project_members pm
                   where pm.project_id = p.id and pm.user_id = m.user_id and pm.role <> 'client'))`);
  return (rows as unknown as { id: string }[]).map((r) => r.id);
}

/**
 * The user's notifications in the current organization, newest first; projects the user no longer reads are left
 * out (OQ-170). `unread` counts every unread one the user may still see.
 */
export async function listNotifications(
  tx: TenantTransaction,
  userId: string,
  filter: { unread?: boolean; offset: number; limit: number },
): Promise<{ items: NotificationRecord[]; total: number; unread: number }> {
  const readable = await readableProjectIds(tx, userId);
  if (readable.length === 0) return { items: [], total: 0, unread: 0 };
  const scope = and(mine(userId), inArray(notifications.projectId, readable));
  const listed = and(scope, filter.unread ? isNull(notifications.readAt) : undefined);
  const rows = await tx
    .select({
      id: notifications.id,
      kind: notifications.kind,
      projectId: notifications.projectId,
      projectName: projects.name,
      entityType: notifications.entityType,
      entityId: notifications.entityId,
      title: notifications.title,
      detail: notifications.detail,
      actorId: notifications.actorId,
      actorName: users.name,
      occurredAt: notifications.occurredAt,
      readAt: notifications.readAt,
    })
    .from(notifications)
    .innerJoin(projects, eq(projects.id, notifications.projectId))
    .leftJoin(users, eq(users.id, notifications.actorId))
    .where(listed)
    .orderBy(desc(notifications.occurredAt), desc(notifications.id))
    .offset(filter.offset)
    .limit(filter.limit);
  const [total] = await tx.select({ n: count() }).from(notifications).where(listed);
  const [unread] = await tx
    .select({ n: count() })
    .from(notifications)
    .where(and(scope, isNull(notifications.readAt)));
  return {
    items: rows.map((r) => ({
      id: r.id,
      kind: r.kind as NotificationKindValue,
      project: { id: r.projectId, name: r.projectName },
      entityType: r.entityType,
      entityId: r.entityId,
      title: r.title,
      detail: r.detail as Record<string, unknown>,
      actor: r.actorId ? { id: r.actorId, name: r.actorName ?? "" } : null,
      occurredAt: r.occurredAt,
      readAt: r.readAt,
    })),
    total: total?.n ?? 0,
    unread: unread?.n ?? 0,
  };
}

/** Marks the user's notifications read: those named, or all of them; returns how many changed. */
export async function markNotificationsRead(
  tx: TenantTransaction,
  userId: string,
  ids: string[] | "all",
): Promise<number> {
  const rows = await tx
    .update(notifications)
    .set({ readAt: sql`now()` })
    .where(
      and(
        mine(userId),
        isNull(notifications.readAt),
        ids === "all" ? undefined : inArray(notifications.id, ids),
      ),
    )
    .returning({ id: notifications.id });
  return rows.length;
}

export interface NotificationSettings {
  /** Kinds turned off in every project. */
  disabledKinds: NotificationKindValue[];
  /** Per-project settings that differ from the default. */
  projects: { projectId: string; muted: boolean; disabledKinds: NotificationKindValue[] }[];
}

export async function getNotificationSettings(
  tx: TenantTransaction,
  userId: string,
): Promise<NotificationSettings> {
  const rows = await tx
    .select({
      projectId: notificationPreferences.projectId,
      muted: notificationPreferences.muted,
      disabledKinds: notificationPreferences.disabledKinds,
    })
    .from(notificationPreferences)
    .where(
      and(
        eq(notificationPreferences.organizationId, sql`app.current_org_id()`),
        eq(notificationPreferences.userId, userId),
      ),
    );
  const base = rows.find((r) => r.projectId === null);
  return {
    disabledKinds: (base?.disabledKinds ?? []) as NotificationKindValue[],
    projects: rows
      .filter((r) => r.projectId !== null)
      .map((r) => ({
        projectId: r.projectId as string,
        muted: r.muted,
        disabledKinds: r.disabledKinds as NotificationKindValue[],
      })),
  };
}

/** Sets the user's default (`projectId` null) or one project's settings; a project row back to defaults is removed. */
export async function setNotificationSettings(
  tx: TenantTransaction,
  userId: string,
  projectId: string | null,
  values: { muted?: boolean; disabledKinds?: readonly NotificationKindValue[] },
): Promise<void> {
  const scope = and(
    eq(notificationPreferences.organizationId, sql`app.current_org_id()`),
    eq(notificationPreferences.userId, userId),
    projectId ? eq(notificationPreferences.projectId, projectId) : isNull(notificationPreferences.projectId),
  );
  const [current] = await tx
    .select({ muted: notificationPreferences.muted, disabledKinds: notificationPreferences.disabledKinds })
    .from(notificationPreferences)
    .where(scope);
  const muted = projectId ? (values.muted ?? current?.muted ?? false) : false;
  const disabledKinds = [
    ...new Set(values.disabledKinds ?? (current?.disabledKinds as NotificationKindValue[]) ?? []),
  ];
  if (!muted && disabledKinds.length === 0) {
    await tx.delete(notificationPreferences).where(scope);
    return;
  }
  if (current) {
    await tx.update(notificationPreferences).set({ muted, disabledKinds }).where(scope);
  } else {
    await tx.insert(notificationPreferences).values({
      organizationId: sql`app.current_org_id()`,
      userId,
      projectId,
      muted,
      disabledKinds,
    });
  }
}
