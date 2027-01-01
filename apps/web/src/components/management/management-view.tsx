"use client";

import {
  getManagementRoute,
  type ManagementOverview,
  type ManagementProject,
  type ProjectHealth,
  RISK_FLAG_KINDS,
  type RiskFlagKind,
} from "@pip/contracts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Fragment, useState } from "react";
import { useCurrentOrg } from "@/components/org/use-org";
import { KIND_LABELS } from "@/components/projects/delivery-panels";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, Td, Th } from "@/components/ui/table";
import { api, errorCode } from "@/lib/api";
import { cn } from "@/lib/utils";

const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 0 });
const dayFormat = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", timeZone: "UTC" });
const day = (d: string | null) => (d ? dayFormat.format(new Date(`${d}T00:00:00Z`)) : "—");
const DAY_MS = 24 * 60 * 60 * 1000;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const HEALTH_LABELS: Record<ProjectHealth, string> = {
  on_track: "On track",
  at_risk: "At risk",
  off_track: "Off track",
};
const HEALTH_STYLES: Record<ProjectHealth, string> = {
  on_track: "border-status-done text-status-done",
  at_risk: "border-status-in-review text-status-in-review",
  off_track: "border-status-blocked text-status-blocked",
};
/** OQ-192, in the words of the S-12 rules. */
const HEALTH_RULE =
  "Off track: any overdue task or late milestone. At risk: only tasks blocked too long or approvals waiting. On track: no flag.";

function ruleText(kind: RiskFlagKind, t: ManagementProject["thresholds"]): string {
  switch (kind) {
    case "task_overdue":
      return "due date passed and the task is not done or cancelled";
    case "task_blocked":
      return `blocked for more than ${plural(t.blocked_days, "day")}`;
    case "milestone_overdue":
      return "target date passed with tasks not done or cancelled";
    case "approval_pending":
      return `approval pending for more than ${plural(t.approval_pending_days, "day")}`;
  }
}

const SORTS = [
  { value: "health", label: "Health (worst first)" },
  { value: "name", label: "Name" },
  { value: "target_date", label: "Target date" },
] as const;
type Sort = (typeof SORTS)[number]["value"];

/**
 * S-14 management view (FR-6.6, AC-25): the organization's projects side by side with health from the risk flags
 * (OQ-192), late milestones, client approvals, scope changes and reports (OQ-193), and the open-task count per
 * assignee per project (D-011). Owners and admins see every project, other members their own (OQ-190). Filters
 * and sort live in the query string; the page refreshes on focus and every 60 s (no organization stream).
 */
export function ManagementView() {
  const { org, session } = useCurrentOrg();
  const search = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const health = (search.get("health") ?? "") as ProjectHealth | "";
  const mine = search.get("mine") === "true";
  const sort = (SORTS.find((s) => s.value === search.get("sort"))?.value ?? "health") as Sort;
  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(search.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    router.replace(`${pathname}${next.size > 0 ? `?${next}` : ""}`);
  };

  const overview = useQuery<ManagementOverview>({
    queryKey: ["org", org?.id ?? "", "management", { health, mine, sort }],
    queryFn: () =>
      api.call(getManagementRoute, {
        params: { orgId: org?.id as string },
        query: { health: health || undefined, mine: mine ? "true" : undefined, sort },
      }),
    enabled: Boolean(org),
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  });

  if (session.isPending) return <Skeleton className="h-32" />;
  if (!org) return null;
  const filtered = Boolean(health || mine);
  const data = overview.data;

  return (
    <section className="grid gap-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-2xl">Management</h1>
          <p className="text-sm text-muted-foreground">
            Every project you can see, side by side. Health comes from the delivery-risk rules, not from Git
            activity.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <NativeSelect
            aria-label="Health"
            value={health}
            onChange={(e) => setParam("health", e.target.value)}
          >
            <option value="">All health</option>
            {(Object.keys(HEALTH_LABELS) as ProjectHealth[]).map((h) => (
              <option key={h} value={h}>
                {HEALTH_LABELS[h]}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            aria-label="Sort by"
            value={sort}
            onChange={(e) => setParam("sort", e.target.value === "health" ? null : e.target.value)}
          >
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </NativeSelect>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={mine}
              onChange={(e) => setParam("mine", e.target.checked ? "true" : null)}
            />
            My projects
          </label>
        </div>
      </header>

      {overview.isPending ? <Skeleton className="h-40" /> : null}
      {overview.isError ? (
        <Alert variant="destructive" className="flex items-center justify-between">
          <span>The management view could not be loaded ({errorCode(overview.error) ?? "network"}).</span>
          <Button size="sm" variant="outline" onClick={() => overview.refetch()}>
            Retry
          </Button>
        </Alert>
      ) : null}
      {data && data.projects.length === 0 ? (
        <Alert>
          {filtered ? "No project matches these filters." : "No projects you can see."}{" "}
          <Link href={`/${org.slug}`} className="text-primary hover:underline">
            Go to the project list
          </Link>
        </Alert>
      ) : null}
      {data && data.projects.length > 0 ? (
        <>
          <Summary data={data} />
          <Tiles data={data} />
          {data.truncated ? (
            <Alert>Only the first 200 projects are shown; filter to see the others.</Alert>
          ) : null}
          <ProjectsTable data={data} orgSlug={org.slug} />
          <div className="grid gap-6 lg:grid-cols-2">
            <LateMilestones data={data} orgSlug={org.slug} />
            <Allocation data={data} orgSlug={org.slug} />
          </div>
        </>
      ) : null}
    </section>
  );
}

function counts(data: ManagementOverview) {
  const by = (h: ProjectHealth) => data.projects.filter((p) => p.health === h).length;
  return {
    onTrack: by("on_track"),
    atRisk: by("at_risk"),
    offTrack: by("off_track"),
    lateMilestones: data.projects.reduce((n, p) => n + p.late_milestones, 0),
    clientApprovals: data.projects.reduce((n, p) => n + p.client_approvals.pending, 0),
    changesWaiting: data.projects.reduce((n, p) => n + p.change_requests.waiting, 0),
  };
}

function Summary({ data }: { data: ManagementOverview }) {
  const c = counts(data);
  return (
    <p className="text-sm">
      {plural(data.projects.length, "project")}: {c.onTrack} on track, {c.atRisk} at risk, {c.offTrack} off
      track; {plural(c.lateMilestones, "milestone")} late; {plural(c.clientApprovals, "client approval")}{" "}
      waiting.
    </p>
  );
}

function Tiles({ data }: { data: ManagementOverview }) {
  const c = counts(data);
  return (
    <section className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6" aria-label="Management tiles">
      <Tile label="On track" value={c.onTrack} />
      <Tile label="At risk" value={c.atRisk} />
      <Tile label="Off track" value={c.offTrack} />
      <Tile label="Late milestones" value={c.lateMilestones} />
      <Tile label="Client approvals pending" value={c.clientApprovals} />
      <Tile label="Change requests waiting" value={c.changesWaiting} />
    </section>
  );
}

function Tile({ label, value }: { label: string; value: number }) {
  return (
    <Card>
      <CardContent className="grid gap-1 p-4">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className="text-2xl font-semibold">{value}</span>
      </CardContent>
    </Card>
  );
}

function ProjectsTable({ data, orgSlug }: { data: ManagementOverview; orgSlug: string }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Table aria-label="Projects">
      <thead>
        <tr>
          <Th>Project</Th>
          <Th>Project manager</Th>
          <Th>Target</Th>
          <Th>Progress</Th>
          <Th>Health</Th>
          <Th>Late milestones</Th>
          <Th>Client approvals</Th>
          <Th>Change requests</Th>
          <Th>Reports</Th>
        </tr>
      </thead>
      <tbody>
        {data.projects.map((p) => {
          const base = `/${orgSlug}/p/${p.id}`;
          const flags = RISK_FLAG_KINDS.reduce((n, k) => n + p.risk_counts[k], 0);
          const oldest = p.client_approvals.oldest_requested_at;
          return (
            <Fragment key={p.id}>
              <tr>
                <Td>
                  <Link href={`${base}/overview`} className="font-medium hover:underline">
                    {p.name}
                  </Link>
                  <span className="ml-2 text-xs text-muted-foreground">{p.status}</span>
                </Td>
                <Td>{p.project_manager?.name ?? "—"}</Td>
                <Td>{day(p.target_date)}</Td>
                <Td>
                  {p.progress ? (
                    <span title={`rule: ${p.progress.rule_name}`}>{percent.format(p.progress.value)}</span>
                  ) : (
                    "—"
                  )}
                </Td>
                <Td>
                  <button
                    type="button"
                    aria-expanded={open === p.id}
                    aria-controls={`health-${p.id}`}
                    onClick={() => setOpen(open === p.id ? null : p.id)}
                    className="flex items-center gap-2"
                  >
                    <Badge className={HEALTH_STYLES[p.health]}>{HEALTH_LABELS[p.health]}</Badge>
                    <span className="text-xs text-muted-foreground">{plural(flags, "flag")}</span>
                  </button>
                </Td>
                <Td>
                  {p.late_milestones > 0 ? (
                    <Link href={`${base}/gantt`} className="text-primary hover:underline">
                      {p.late_milestones}
                    </Link>
                  ) : (
                    0
                  )}
                </Td>
                <Td>
                  {p.client_approvals.pending > 0 ? (
                    <Link href={`${base}/overview#approvals`} className="text-primary hover:underline">
                      {p.client_approvals.pending}
                      {oldest
                        ? ` · oldest ${plural(Math.floor((Date.now() - Date.parse(oldest)) / DAY_MS), "day")}`
                        : ""}
                    </Link>
                  ) : (
                    0
                  )}
                </Td>
                <Td>
                  <Link
                    href={`${base}/overview`}
                    className="hover:underline"
                    title="waiting · decided in 30 days"
                  >
                    {p.change_requests.waiting} waiting · {p.change_requests.decided_recently} decided
                  </Link>
                </Td>
                <Td>
                  <span className="grid text-xs">
                    {p.reports.daily ? (
                      <Link href={`${base}/docs/${p.reports.daily.id}`} className="hover:underline">
                        Daily {day(p.reports.daily.date)}
                      </Link>
                    ) : null}
                    {p.reports.weekly ? (
                      <Link href={`${base}/docs/${p.reports.weekly.id}`} className="hover:underline">
                        Weekly {day(p.reports.weekly.date)}
                      </Link>
                    ) : null}
                    {!p.reports.daily && !p.reports.weekly ? (
                      <span className="text-muted-foreground">—</span>
                    ) : null}
                  </span>
                </Td>
              </tr>
              {open === p.id ? (
                <tr id={`health-${p.id}`}>
                  <Td colSpan={9} className="bg-muted/40 py-3">
                    <HealthPanel project={p} today={data.today} timeZone={data.time_zone} base={base} />
                  </Td>
                </tr>
              ) : null}
            </Fragment>
          );
        })}
      </tbody>
    </Table>
  );
}

function HealthPanel({
  project,
  today,
  timeZone,
  base,
}: {
  project: ManagementProject;
  today: string;
  timeZone: string;
  base: string;
}) {
  return (
    <section aria-label={`How the health of ${project.name} is found`} className="grid gap-2 text-sm">
      <p>
        Health: <b>{HEALTH_LABELS[project.health]}</b>. How it is chosen: {HEALTH_RULE}
      </p>
      <ul className="grid gap-1">
        {RISK_FLAG_KINDS.map((k) => (
          <li
            key={k}
            className={cn("flex justify-between gap-4", project.risk_counts[k] > 0 && "font-medium")}
          >
            <span>
              {KIND_LABELS[k]}: {ruleText(k, project.thresholds)}
            </span>
            <span>{project.risk_counts[k]}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        Judged on {day(today)} ({timeZone}).{" "}
        <Link href={`${base}/overview`} className="text-primary hover:underline">
          See each flag on the project overview
        </Link>
      </p>
    </section>
  );
}

function LateMilestones({ data, orgSlug }: { data: ManagementOverview; orgSlug: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Delayed milestones</CardTitle>
      </CardHeader>
      <CardContent>
        {data.late_milestones.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No milestone is past its target date with work left.
          </p>
        ) : (
          <ul aria-label="Delayed milestones" className="grid gap-1.5 text-sm">
            {data.late_milestones.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-2">
                <Link href={`/${orgSlug}/p/${m.project.id}/gantt`} className="font-medium hover:underline">
                  {m.name}
                </Link>
                <span className="text-muted-foreground">{m.project.name}</span>
                <span className="ml-auto text-muted-foreground">
                  target {day(m.target_date)} · {plural(m.open_tasks, "unfinished task")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/** D-011: open tasks (not done or cancelled) per assignee per project; nothing about capacity. */
function Allocation({ data, orgSlug }: { data: ManagementOverview; orgSlug: string }) {
  const projects = data.projects.filter((p) =>
    data.allocation.some((a) => a.counts.some((c) => c.project_id === p.id)),
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Resource allocation</CardTitle>
        <p className="text-xs text-muted-foreground">
          Open tasks (not done or cancelled) per assignee per project. Unassigned tasks and capacity are not
          shown.
        </p>
      </CardHeader>
      <CardContent>
        {data.allocation.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nobody has an open task.</p>
        ) : (
          <Table aria-label="Resource allocation">
            <thead>
              <tr>
                <Th>Person</Th>
                {projects.map((p) => (
                  <Th key={p.id} className="text-right">
                    {p.name}
                  </Th>
                ))}
                <Th className="text-right">Total</Th>
              </tr>
            </thead>
            <tbody>
              {data.allocation.map((a) => (
                <tr key={a.assignee.id}>
                  <Td>{a.assignee.name}</Td>
                  {projects.map((p) => {
                    const open = a.counts.find((c) => c.project_id === p.id)?.open ?? 0;
                    return (
                      <Td key={p.id} className="text-right">
                        {open > 0 ? (
                          <Link
                            href={`/${orgSlug}/p/${p.id}/board?assignee=${a.assignee.id}`}
                            className="text-primary hover:underline"
                            title={`${a.assignee.name} in ${p.name}: ${open} open — open on the board`}
                          >
                            {open}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">·</span>
                        )}
                      </Td>
                    );
                  })}
                  <Td className="text-right font-medium">{a.total}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
