"use client";

import {
  countTasksRoute,
  getProgressRoute,
  getProjectRoute,
  listTasksRoute,
  type ProjectDetail,
  type ProjectProgress,
  type Task,
} from "@pip/contracts";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorCode } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { cn } from "@/lib/utils";
import { useProjectChoices } from "../tasks/use-project-data";
import { DeliveryRisks, PendingApprovals, RequirementChanges } from "./delivery-panels";
import { StatusPill } from "./status-pill";

const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 0 });
const pct = (value: number | null) => (value === null ? "—" : percent.format(value));
const share = (part: number, whole: number) => (whole > 0 ? part / whole : null);
const dayFormat = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", timeZone: "UTC" });
const day = (d: string | null) => (d ? dayFormat.format(new Date(`${d}T00:00:00Z`)) : "—");

/** Statuses the rule counts (all but cancelled): the counted-task list asks for exactly these. */
const COUNTED_STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked", "done"] as const;

/**
 * S-12 PM overview (FR-6.2, FR-6.7, AC-13): progress with the rule and inputs that produced it ("How this is
 * counted", with the counted tasks on demand), tiles, distribution by status / assignee / repository, milestones,
 * blocked tasks and the weekly done trend. A milestone filter in the query string scopes the whole page; every
 * segment opens the board filtered the same way. Its queries sit under the project's key, so the project stream
 * refreshes them. Delivery risks, outstanding approvals and requirement changes (T-088) cover the whole project.
 */
export function ProjectOverview() {
  const { orgSlug, projectId } = useParams<{ orgSlug: string; projectId: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const milestoneId = search.get("milestone") ?? undefined;
  const base = `/${orgSlug}/p/${projectId}`;
  const { milestones } = useProjectChoices(projectId);
  const project = useQuery<ProjectDetail>({
    queryKey: [...projectKey(projectId), "detail"],
    queryFn: () => api.call(getProjectRoute, { params: { projectId } }),
  });
  const progress = useQuery<ProjectProgress>({
    queryKey: [...projectKey(projectId), "progress", milestoneId ?? "all"],
    queryFn: () =>
      api.call(getProgressRoute, { params: { projectId }, query: { milestone_id: milestoneId } }),
  });
  const tasks = useQuery<{ items: Task[]; total?: number }>({
    queryKey: [...projectKey(projectId), "tasks", "latest"],
    queryFn: () =>
      api.call(listTasksRoute, { params: { projectId }, query: { limit: 10, sort: "-updated_at" } }),
  });

  if (project.isPending) return <Skeleton className="h-32" />;
  if (project.isError) {
    return (
      <Alert variant="destructive">
        {errorCode(project.error) === "not_found" ? "Project not found." : "The project could not be loaded."}
      </Alert>
    );
  }
  const p = project.data;
  const boardHref = (params: Record<string, string>) => {
    const next = new URLSearchParams(params);
    if (milestoneId) next.set("milestone", milestoneId);
    return `${base}/board?${next}`;
  };

  return (
    <section className="grid gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-2xl">{p.name}</h1>
          {p.description ? <p className="text-muted-foreground">{p.description}</p> : null}
        </div>
        <NativeSelect
          aria-label="Milestone"
          value={milestoneId ?? ""}
          onChange={(e) => {
            const next = new URLSearchParams(search.toString());
            if (e.target.value) next.set("milestone", e.target.value);
            else next.delete("milestone");
            router.replace(`${pathname}${next.size > 0 ? `?${next}` : ""}`);
          }}
        >
          <option value="">All milestones</option>
          {milestones.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </NativeSelect>
      </header>

      {progress.isPending ? <Skeleton className="h-40" /> : null}
      {progress.isError ? (
        <Alert variant="destructive" className="flex items-center justify-between">
          <span>Progress could not be loaded ({errorCode(progress.error) ?? "network"}).</span>
          <Button size="sm" variant="outline" onClick={() => progress.refetch()}>
            Retry
          </Button>
        </Alert>
      ) : null}
      {progress.data ? (
        <>
          <Summary progress={progress.data} />
          <Tiles progress={progress.data} boardHref={boardHref} />
          <div className="grid gap-6 lg:grid-cols-[1fr_24rem]">
            <div className="grid content-start gap-6">
              <DeliveryRisks projectId={projectId} base={base} />
              <Milestones progress={progress.data} base={base} />
              <Distribution projectId={projectId} milestoneId={milestoneId} boardHref={boardHref} />
              <Trend trend={progress.data.trend} />
            </div>
            <div className="grid content-start gap-6">
              <Explain
                progress={progress.data}
                projectId={projectId}
                milestoneId={milestoneId}
                settingsHref={p.permissions.includes("project.manage") ? `${base}/settings` : null}
              />
              <Blocked progress={progress.data} base={base} boardHref={boardHref} />
              <PendingApprovals projectId={projectId} base={base} />
              <RequirementChanges projectId={projectId} base={base} />
            </div>
          </div>
        </>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Latest tasks</CardTitle>
        </CardHeader>
        <CardContent>
          {tasks.isPending ? <Skeleton className="h-16" /> : null}
          {tasks.data?.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No tasks yet.</p>
          ) : null}
          <ul aria-label="Latest tasks" className="divide-y">
            {tasks.data?.items.map((t) => (
              <li key={t.id} className="flex h-9 items-center gap-3 text-sm">
                <StatusPill status={t.status} />
                <Link href={`${base}/tasks/${t.id}`} className="min-w-0 flex-1 truncate hover:underline">
                  {t.title}
                </Link>
                {t.external_id ? (
                  <span className="font-mono text-xs text-muted-foreground">{t.external_id}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </section>
  );
}

/** One sentence above the tiles (S-12): the figure with its rule, the leading and trailing milestone, ready work. */
function Summary({ progress }: { progress: ProjectProgress }) {
  const ranked = progress.milestones
    .filter((m) => m.total > 0)
    .map((m) => ({ ...m, share: m.done / m.total }))
    .sort((a, b) => b.share - a.share);
  const lead = ranked[0];
  const trail = ranked.length > 1 ? ranked[ranked.length - 1] : undefined;
  const parts = [
    progress.value === null
      ? "Nothing to measure yet"
      : `${pct(progress.value)} done (rule: ${progress.rule.name.toLowerCase()})`,
  ];
  if (lead && trail && lead.id !== trail.id) {
    parts.push(`${lead.name} leads at ${pct(lead.share)}, ${trail.name} trails at ${pct(trail.share)}`);
  }
  parts.push(`${progress.tiles.ready} ${progress.tiles.ready === 1 ? "task" : "tasks"} ready to start`);
  return <p className="text-sm">{parts.join("; ")}.</p>;
}

function Tiles({
  progress,
  boardHref,
}: {
  progress: ProjectProgress;
  boardHref: (params: Record<string, string>) => string;
}) {
  const t = progress.tiles;
  return (
    <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" aria-label="Progress tiles">
      <Tile
        label="Done"
        value={pct(progress.value)}
        note={`${progress.inputs.done} of ${progress.inputs.counted} counted · ${progress.rule.name.toLowerCase()}`}
      />
      <Tile label="In progress / review" value={String(t.in_progress)} />
      <Tile label="Ready" value={String(t.ready)} note="backlog and todo, nothing blocking" />
      <Tile label="Waiting" value={String(t.waiting)} note="held by an open blocker" />
      <Tile
        label="⛔ Blocked"
        value={String(t.blocked)}
        note={
          <Link href={boardHref({ blocked: "true" })} className="text-primary hover:underline">
            See on board
          </Link>
        }
      />
    </section>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note?: React.ReactNode }) {
  return (
    <Card>
      <CardContent className="grid gap-1 p-4">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className="text-2xl font-semibold">{value}</span>
        {note ? <span className="text-xs text-muted-foreground">{note}</span> : null}
      </CardContent>
    </Card>
  );
}

/** "How this is counted" (FR-6.7, AC-13): rule, formula, inputs and, on demand, the tasks the rule counted. */
function Explain({
  progress,
  projectId,
  milestoneId,
  settingsHref,
}: {
  progress: ProjectProgress;
  projectId: string;
  milestoneId: string | undefined;
  settingsHref: string | null;
}) {
  const [open, setOpen] = useState(false);
  const i = progress.inputs;
  const counted = useQuery({
    queryKey: [...projectKey(projectId), "progress", "explain", milestoneId ?? "all"],
    queryFn: async () => {
      const [explained, list] = await Promise.all([
        api.call(getProgressRoute, {
          params: { projectId },
          query: { milestone_id: milestoneId, explain: "1" },
        }),
        api.call(listTasksRoute, {
          params: { projectId },
          query: {
            status: [...COUNTED_STATUSES],
            milestone_id: milestoneId ? [milestoneId] : undefined,
            limit: 100,
            sort: "title",
          },
        }),
      ]);
      const ids = new Set(explained.counted_task_ids ?? []);
      return { total: ids.size, items: list.items.filter((t) => ids.has(t.id)) };
    },
    enabled: open,
  });
  const weighted = i.weights !== undefined;
  return (
    <section aria-label="How this is counted" className="grid gap-2 rounded-md border bg-card p-4 text-sm">
      <h2 className="font-medium">How this is counted</h2>
      <dl className="grid grid-cols-[6rem_1fr] gap-x-2 gap-y-1">
        <dt className="text-muted-foreground">Rule</dt>
        <dd>
          {progress.rule.name}
          {settingsHref ? (
            <>
              {" · "}
              <Link href={settingsHref} className="text-primary hover:underline">
                change
              </Link>
            </>
          ) : null}
        </dd>
        <dt className="text-muted-foreground">Formula</dt>
        <dd>{progress.rule.formula}</dd>
        <dt className="text-muted-foreground">Inputs</dt>
        <dd>
          {weighted
            ? `done weight ${i.done_weight} · counted weight ${i.counted_weight} → ${i.done_weight} ÷ ${i.counted_weight}`
            : `done ${i.done} · all ${i.total} · cancelled ${i.cancelled_excluded} → ${i.done} ÷ ${i.counted}`}
        </dd>
        {weighted && i.weights ? (
          <>
            <dt className="text-muted-foreground">Weights</dt>
            <dd>
              {Object.entries(i.weights)
                .map(([k, v]) => `${k} ${v}`)
                .join(" · ")}
            </dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">Result</dt>
        <dd className="font-medium">
          {progress.value === null ? "nothing to measure" : pct(progress.value)}
        </dd>
        <dt className="text-muted-foreground">Scope</dt>
        <dd>all repositories and platform tasks{milestoneId ? "; one milestone" : "; all milestones"}</dd>
      </dl>
      <Button size="sm" variant="outline" className="justify-self-start" onClick={() => setOpen((o) => !o)}>
        {open ? "Hide the counted tasks" : `Show the ${i.counted} counted tasks`}
      </Button>
      {open ? (
        counted.isPending ? (
          <Skeleton className="h-16" />
        ) : counted.isError ? (
          <p className="text-destructive">The counted tasks could not be loaded.</p>
        ) : (
          <ul aria-label="Counted tasks" className="grid gap-1">
            {counted.data.items.map((t) => (
              <li key={t.id} className="flex items-center gap-2">
                <StatusPill status={t.status} />
                <span className="truncate">{t.title}</span>
                {weighted ? (
                  <span className="ml-auto text-xs text-muted-foreground">{t.priority ?? "no priority"}</span>
                ) : null}
              </li>
            ))}
            {counted.data.total > counted.data.items.length ? (
              <li className="text-muted-foreground">
                and {counted.data.total - counted.data.items.length} more
              </li>
            ) : null}
          </ul>
        )
      ) : null}
    </section>
  );
}

function Milestones({ progress, base }: { progress: ProjectProgress; base: string }) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-base">Milestones</CardTitle>
        <Link href={`${base}/gantt`} className="text-sm text-primary hover:underline">
          Open in Gantt
        </Link>
      </CardHeader>
      <CardContent>
        {progress.milestones.length === 0 ? (
          <p className="text-sm text-muted-foreground">No milestones yet.</p>
        ) : (
          <ul aria-label="Milestones" className="grid gap-3">
            {progress.milestones.map((m) => {
              const s = share(m.done, m.total);
              return (
                <li key={m.id} className={cn("grid gap-1 text-sm", m.is_late && "font-medium")}>
                  <span className="flex flex-wrap items-center gap-2">
                    <span>{m.name}</span>
                    <span className="text-muted-foreground">{day(m.target_date)}</span>
                    <span className="text-xs text-muted-foreground">{m.status}</span>
                    {m.is_late ? <span className="text-xs text-status-blocked">⚠ Late</span> : null}
                    <span className="ml-auto text-muted-foreground">
                      {m.done} of {m.total}
                      {s === null ? "" : ` · ${pct(s)}`}
                    </span>
                  </span>
                  <Bar value={s ?? 0} label={`${m.name}: ${m.done} of ${m.total}`} tone="done" />
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/** A thin horizontal bar: one value on a 0 – 1 track; the numbers next to it carry the reading. */
function Bar({
  value,
  label,
  tone = "primary",
}: {
  value: number;
  label: string;
  tone?: "done" | "primary";
}) {
  return (
    <span className="block h-2 rounded-sm bg-muted" title={label}>
      <span
        className={cn("block h-2 rounded-sm", tone === "done" ? "bg-status-done" : "bg-primary")}
        style={{ width: `${Math.round(value * 100)}%` }}
      />
    </span>
  );
}

const GROUPS = [
  { by: "status", title: "By status", param: "status" },
  { by: "assignee", title: "By assignee", param: "assignee" },
  { by: "repository", title: "By repository", param: "source" },
] as const;

/** Task distribution (R-11): one bar per group, each opens the board filtered to it. */
function Distribution({
  projectId,
  milestoneId,
  boardHref,
}: {
  projectId: string;
  milestoneId: string | undefined;
  boardHref: (params: Record<string, string>) => string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Distribution</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-3">
        {GROUPS.map((g) => (
          <DistributionGroup
            key={g.by}
            group={g}
            projectId={projectId}
            milestoneId={milestoneId}
            boardHref={boardHref}
          />
        ))}
      </CardContent>
    </Card>
  );
}

function DistributionGroup({
  group,
  projectId,
  milestoneId,
  boardHref,
}: {
  group: (typeof GROUPS)[number];
  projectId: string;
  milestoneId: string | undefined;
  boardHref: (params: Record<string, string>) => string;
}) {
  const counts = useQuery({
    queryKey: [...projectKey(projectId), "tasks", "counts", group.by, milestoneId ?? "all"],
    queryFn: () =>
      api.call(countTasksRoute, {
        params: { projectId },
        query: { group_by: group.by, milestone_id: milestoneId ? [milestoneId] : undefined },
      }),
  });
  const items = counts.data?.items ?? [];
  const max = Math.max(1, ...items.map((i) => i.count));
  return (
    <section aria-label={group.title} className="grid content-start gap-2 text-sm">
      <h3 className="text-xs text-muted-foreground">{group.title}</h3>
      {counts.isPending ? <Skeleton className="h-16" /> : null}
      {counts.isError ? <p className="text-xs text-destructive">Could not be loaded.</p> : null}
      {counts.data && items.length === 0 ? <p className="text-xs text-muted-foreground">No tasks.</p> : null}
      <ul className="grid gap-1.5">
        {items.map((i) => (
          <li key={i.key}>
            <Link
              href={boardHref({ [group.param]: i.key })}
              className="grid gap-0.5 rounded-sm hover:bg-accent/60"
              title={`${i.label}: ${i.count} — open on the board`}
            >
              <span className="flex justify-between gap-2">
                <span className="truncate">
                  {group.by === "status" ? i.label.replace("_", " ") : i.label}
                </span>
                <span className="text-muted-foreground">{i.count}</span>
              </span>
              <Bar value={i.count / max} label={`${i.label}: ${i.count}`} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Tasks set to done per week, 12 weeks (OQ-108): thin columns, the latest value labelled, a table for readers. */
function Trend({ trend }: { trend: ProjectProgress["trend"] }) {
  const max = Math.max(1, ...trend.map((w) => w.done));
  const last = trend[trend.length - 1];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Done per week</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2">
        <div className="flex h-24 items-end gap-0.5" aria-hidden="true">
          {trend.map((w) => (
            <span
              key={w.week}
              className="flex-1 rounded-t-sm bg-primary"
              style={{ height: `${Math.max(2, (w.done / max) * 100)}%`, opacity: w.done === 0 ? 0.25 : 1 }}
              title={`Week of ${day(w.week)}: ${w.done} done`}
            />
          ))}
        </div>
        <p className="flex justify-between text-xs text-muted-foreground">
          <span>{trend[0] ? day(trend[0].week) : ""}</span>
          <span>{last ? `this week: ${last.done}` : ""}</span>
        </p>
        <table className="sr-only">
          <caption>Tasks done per week</caption>
          <thead>
            <tr>
              <th>Week of</th>
              <th>Done</th>
            </tr>
          </thead>
          <tbody>
            {trend.map((w) => (
              <tr key={w.week}>
                <td>{day(w.week)}</td>
                <td>{w.done}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

function Blocked({
  progress,
  base,
  boardHref,
}: {
  progress: ProjectProgress;
  base: string;
  boardHref: (params: Record<string, string>) => string;
}) {
  return (
    <section aria-label="Blocked tasks" className="grid gap-2 rounded-md border bg-card p-4 text-sm">
      <h2 className="font-medium">Blocked tasks</h2>
      {progress.blocked.length === 0 ? <p className="text-muted-foreground">Nothing is blocked.</p> : null}
      <ul className="grid gap-1.5">
        {progress.blocked.map((b) => (
          <li key={b.id} className="grid">
            <Link href={`${base}/tasks/${b.id}`} className="font-medium hover:underline">
              ⛔ {b.title}
            </Link>
            <span className="text-xs text-muted-foreground">
              {b.blocked_by.length > 0
                ? `by ${b.blocked_by.map((x) => x.title).join(", ")}`
                : `status "${b.status}"`}
              {" · since "}
              {new Date(b.since).toLocaleDateString("en", { day: "numeric", month: "short" })}
              {" · "}
              {b.assignee?.name ?? "unassigned"}
            </span>
          </li>
        ))}
      </ul>
      {progress.blocked_total > 0 ? (
        <Link href={boardHref({ blocked: "true" })} className="text-primary hover:underline">
          See all {progress.blocked_total} on the board
        </Link>
      ) : null}
    </section>
  );
}
