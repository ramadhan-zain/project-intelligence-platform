"use client";

// In-app notifications (T-086, FR-12.1, FR-12.2; OQ-026, OQ-170, OQ-171): the bell in the top bar with the unread
// count, and the page that lists the caller's notifications in one organization, marks them read and keeps the
// settings: kinds turned off everywhere, and projects muted. The list refreshes every 30 s and on focus (OQ-172).
import {
  getNotificationSettingsRoute,
  listNotificationsRoute,
  markNotificationsReadRoute,
  NOTIFICATION_KINDS,
  type Notification,
  type NotificationKind,
  type NotificationList,
  type NotificationSettings,
  updateNotificationSettingsRoute,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { useOrgProjects } from "@/components/shell/switcher";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage } from "@/lib/api";
import { activeMemberships, useRequiredSession } from "@/lib/session";
import { cn } from "@/lib/utils";

const REFRESH_MS = 30_000;
export const notificationsKey = (orgId: string) => ["notifications", orgId] as const;

export const KIND_LABELS: Record<NotificationKind, string> = {
  task_assigned: "Task assigned to me",
  task_completed: "Task completed",
  task_blocked: "Task blocked",
  pull_request_merged: "Pull request merged",
  qa_failed: "QA failure",
  requirement_changed: "Requirement changed",
  approval_pending: "Approval waiting",
  milestone_changed: "Milestone changed",
};

const timeFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

function useNotifications(orgId: string | undefined, unread = false) {
  return useQuery<NotificationList>({
    queryKey: [...notificationsKey(orgId ?? ""), { unread }],
    queryFn: () =>
      api.call(listNotificationsRoute, {
        query: { organization_id: orgId as string, unread: unread ? "true" : undefined, limit: 50 },
      }),
    enabled: Boolean(orgId),
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: true,
  });
}

/** The bell of the top bar: the unread count of the current organization, linking to the list. */
export function NotificationBell({ orgId, orgSlug }: { orgId: string; orgSlug: string }) {
  const list = useNotifications(orgId, true);
  const unread = list.data?.unread ?? 0;
  return (
    <Button asChild variant="ghost" size="sm" className="relative">
      <Link
        href={`/notifications?org=${encodeURIComponent(orgSlug)}`}
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
      >
        <svg
          aria-hidden
          viewBox="0 0 24 24"
          className="size-4"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {unread > 0 ? (
          <span className="absolute -right-1 -top-1 rounded-full bg-primary px-1.5 text-[10px] font-medium text-primary-foreground">
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </Link>
    </Button>
  );
}

/** Where a notification opens (the entity's own screen in its project). */
function hrefOf(orgSlug: string, n: Notification): string {
  const base = `/${orgSlug}/p/${n.project.id}`;
  switch (n.entity.type) {
    case "task":
      return `${base}/tasks/${n.entity.id}`;
    case "requirement":
      return `${base}/requirements/${n.entity.id}`;
    case "qa_result":
      return `${base}/qa`;
    case "milestone":
      return `${base}/gantt`;
    case "pull_request":
      return `${base}/developer`;
    case "approval": {
      const target = n.detail.entity_type;
      const id = String(n.detail.entity_id ?? "");
      if (target === "design_reference") return `${base}/design/${id}`;
      if (target === "requirement") return `${base}/requirements/${id}`;
      return `${base}/overview`;
    }
  }
}

function sentence(n: Notification): string {
  const who = n.actor ? `${n.actor.name}: ` : "";
  switch (n.kind) {
    case "task_assigned":
      return `${who}assigned you ${n.entity.title}`;
    case "task_completed":
      return `${who}completed ${n.entity.title}`;
    case "task_blocked":
      return `${who}marked ${n.entity.title} blocked`;
    case "pull_request_merged":
      return `Pull request #${String(n.detail.number ?? "")} merged: ${n.entity.title}`;
    case "qa_failed":
      return `${who}QA failed: ${n.entity.title}`;
    case "requirement_changed":
      return `${who}changed ${n.entity.title} (version ${String(n.detail.version ?? "")})`;
    case "approval_pending":
      return `${who}asks for your approval: ${n.entity.title}`;
    case "milestone_changed":
      return `Milestone changed: ${n.entity.title}`;
  }
}

export function NotificationsPage() {
  const session = useRequiredSession();
  const router = useRouter();
  const params = useSearchParams();
  const memberships = activeMemberships(session.data);
  const membership = memberships.find((m) => m.organization.slug === params.get("org")) ?? memberships[0];
  const org = membership?.organization;
  const [unreadOnly, setUnreadOnly] = useState(false);
  const list = useNotifications(org?.id, unreadOnly);
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  async function markRead(ids?: string[]) {
    if (!org) return;
    setError(null);
    try {
      await api.call(markNotificationsReadRoute, { body: { organization_id: org.id, ids } });
      await queryClient.invalidateQueries({ queryKey: notificationsKey(org.id) });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (session.isPending || !session.data) return <Skeleton className="m-6 h-8 w-64" />;
  if (!org) {
    return (
      <main className="mx-auto max-w-md p-6">
        <Alert>You are not in an organization yet.</Alert>
      </main>
    );
  }
  return (
    <main className="mx-auto grid w-full max-w-3xl gap-4 p-6">
      <nav aria-label="Breadcrumb" className="text-sm">
        <Link href={`/${org.slug}`} className="text-primary hover:underline">
          {org.name}
        </Link>
      </nav>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl">Notifications</h1>
        <div className="flex items-center gap-2 text-sm">
          {memberships.length > 1 ? (
            <NativeSelect
              aria-label="Organization"
              value={org.slug}
              onChange={(e) => router.replace(`/notifications?org=${encodeURIComponent(e.target.value)}`)}
            >
              {memberships.map((m) => (
                <option key={m.organization.id} value={m.organization.slug}>
                  {m.organization.name}
                </option>
              ))}
            </NativeSelect>
          ) : null}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} />
            Unread only
          </label>
          <Button size="sm" variant="outline" onClick={() => markRead()} disabled={!list.data?.unread}>
            Mark all read
          </Button>
        </div>
      </div>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {list.isPending ? (
        <Skeleton className="h-32" />
      ) : list.isError ? (
        <Alert variant="destructive">Notifications could not be loaded.</Alert>
      ) : list.data.items.length === 0 ? (
        <Alert>{unreadOnly ? "No unread notifications." : "No notifications yet."}</Alert>
      ) : (
        <ul className="grid gap-1" aria-label="Notifications">
          {list.data.items.map((n) => (
            <li
              key={n.id}
              className={cn(
                "flex items-start justify-between gap-3 rounded-md border px-3 py-2 text-sm",
                n.read_at ? "bg-card" : "border-primary/40 bg-accent/40",
              )}
            >
              <span className="min-w-0">
                <Link
                  href={hrefOf(org.slug, n)}
                  className="font-medium hover:underline"
                  onClick={() => (n.read_at ? undefined : void markRead([n.id]))}
                >
                  {sentence(n)}
                </Link>
                <span className="block text-xs text-muted-foreground">
                  {n.project.name} · {KIND_LABELS[n.kind]} · {timeFormat.format(new Date(n.occurred_at))}
                </span>
              </span>
              {n.read_at ? null : (
                <Button size="sm" variant="ghost" onClick={() => markRead([n.id])}>
                  Mark read
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <NotificationSettingsCard orgId={org.id} />
    </main>
  );
}

function NotificationSettingsCard({ orgId }: { orgId: string }) {
  const queryClient = useQueryClient();
  const key = [...notificationsKey(orgId), "settings"];
  const settings = useQuery<NotificationSettings>({
    queryKey: key,
    queryFn: () => api.call(getNotificationSettingsRoute, { query: { organization_id: orgId } }),
  });
  const projects = useOrgProjects(orgId);
  const [error, setError] = useState<string | null>(null);

  async function save(body: { project_id?: string; muted?: boolean; disabled_kinds?: NotificationKind[] }) {
    setError(null);
    try {
      const next = await api.call(updateNotificationSettingsRoute, {
        body: { organization_id: orgId, ...body },
      });
      queryClient.setQueryData(key, next);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (settings.isPending) return <Skeleton className="h-32" />;
  if (settings.isError) return <Alert variant="destructive">Settings could not be loaded.</Alert>;
  const off = new Set(settings.data.disabled_kinds);
  const muted = new Set(settings.data.projects.filter((p) => p.muted).map((p) => p.project_id));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Notification settings</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        <fieldset className="grid gap-1.5">
          <legend className="mb-1 font-medium">Notify me about</legend>
          {NOTIFICATION_KINDS.map((kind) => (
            <label key={kind} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={!off.has(kind)}
                onChange={(e) =>
                  save({
                    disabled_kinds: e.target.checked
                      ? settings.data.disabled_kinds.filter((k) => k !== kind)
                      : [...settings.data.disabled_kinds, kind],
                  })
                }
              />
              {KIND_LABELS[kind]}
            </label>
          ))}
        </fieldset>
        <fieldset className="grid gap-1.5">
          <legend className="mb-1 font-medium">Muted projects</legend>
          {projects.isPending ? (
            <Skeleton className="h-8" />
          ) : (projects.data ?? []).length === 0 ? (
            <p className="text-muted-foreground">No projects.</p>
          ) : (
            (projects.data ?? []).map((p) => (
              <label key={p.id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={muted.has(p.id)}
                  onChange={(e) => save({ project_id: p.id, muted: e.target.checked })}
                />
                Mute {p.name}
              </label>
            ))
          )}
        </fieldset>
      </CardContent>
    </Card>
  );
}
