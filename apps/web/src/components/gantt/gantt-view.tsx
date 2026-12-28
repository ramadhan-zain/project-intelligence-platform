"use client";

import {
  getScheduleRoute,
  type ListTasksQuery,
  type ScheduleQuery,
  type ScheduleResponse,
  type ScheduleTask,
  updateTaskRoute,
} from "@pip/contracts";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { type MouseEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { BoardFilterBar } from "@/components/tasks/board-filters";
import { type BoardFilters, filterQuery, formatDate, label, readFilters } from "@/components/tasks/shared";
import { TaskSheet, useSheetHref } from "@/components/tasks/task-sheet";
import { useProject, useProjectChoices } from "@/components/tasks/use-project-data";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorCode, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { cn } from "@/lib/utils";

const DAY_MS = 86_400_000;
/** The chart draws at most this many tasks; beyond it asks for a milestone filter (S-13). */
const CAP = 1000;
const ROW = 32;
const ZOOMS = { day: 32, week: 10, month: 3 } as const;
type Zoom = keyof typeof ZOOMS;

const dayNumber = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / DAY_MS);
const isoDay = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const todayNumber = () => Math.floor(Date.now() / DAY_MS);
const monthFormat = new Intl.DateTimeFormat("en", { month: "short", year: "numeric", timeZone: "UTC" });
const dayFormat = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", timeZone: "UTC" });

const FINISHED = new Set(["done", "cancelled"]);
const isOverdue = (t: ScheduleTask, today: number) =>
  t.due !== null && dayNumber(t.due) < today && !FINISHED.has(t.status);

const BAR_TONE: Record<string, string> = {
  backlog: "bg-status-backlog",
  todo: "bg-status-todo",
  in_progress: "bg-status-in-progress",
  in_review: "bg-status-in-review",
  blocked: "bg-status-blocked",
  done: "bg-status-done",
  cancelled: "bg-status-cancelled",
};

/** The board's filters in the schedule's terms (R-20): `milestone` → `milestone_id`, `source` → `repository`. */
function scheduleQuery(f: BoardFilters): Partial<ScheduleQuery> {
  const { milestone_id, source, ...rest } = filterQuery(f, true) as Partial<ListTasksQuery>;
  return { ...rest, milestone_id, repository: source } as Partial<ScheduleQuery>;
}

/** Why a bar can't be dragged, or null when it can (T-078: platform-native tasks only). */
function dragLock(t: ScheduleTask, canWrite: boolean): string | null {
  if (!canWrite) return "Your project role does not allow changing tasks";
  if (t.source.type !== "platform") {
    const from = t.source.repository?.name ?? t.source.type;
    return `Synchronized from ${from}: only platform tasks are rescheduled by dragging. Change its dates in task detail.`;
  }
  if (t.start === null && t.due === null) return "No dates to move";
  return null;
}

interface Row {
  kind: "group" | "task";
  key: string;
  task?: ScheduleTask;
  group?: { id: string; name: string; target: string | null; count: number; collapsed: boolean };
}

/**
 * S-13 Gantt (FR-5.13, D-006, OQ-035): tasks as bars from start to due, grouped by milestone in milestone order,
 * milestone targets as ◆ markers and a dashed "today" line; dependency arrows run from the blocking bar's end to the
 * blocked bar's start. A start derived from the first move to `in_progress` draws hatched; a due date alone is a ▼
 * marker; a task with neither sits in the "Unscheduled" lane. Blocked and overdue tasks are outlined and say so in
 * text. The board's filters (same query string), day / week / month zoom, a bar opens the task sheet. Dragging a bar
 * moves `start_date` / `due_date` of a platform-native task (If-Match); other bars are locked with the reason. The
 * project stream refetches the chart (FR-9.13).
 */
export function GanttView() {
  const { projectId } = useParams<{ projectId: string }>();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const queryClient = useQueryClient();
  const filters = readFilters(search);
  const zoom: Zoom = (["day", "week", "month"] as const).find((z) => z === search.get("zoom")) ?? "week";
  const px = ZOOMS[zoom];
  const { can } = useProject(projectId);
  const canWrite = can("task.write");
  const { milestones } = useProjectChoices(projectId);
  const sheetHref = useSheetHref();
  const [generation, setGeneration] = useState(0);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  function replace(next: URLSearchParams) {
    router.replace(`${pathname}${next.size > 0 ? `?${next}` : ""}`);
  }
  function set(name: string, value: string | null) {
    const next = new URLSearchParams(search.toString());
    if (value) next.set(name, value);
    else next.delete(name);
    replace(next);
  }
  function clear() {
    const next = new URLSearchParams();
    if (search.get("zoom")) next.set("zoom", zoom);
    setGeneration((g) => g + 1);
    replace(next);
  }

  const schedule = useInfiniteQuery({
    queryKey: [...projectKey(projectId), "schedule", filters],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.call(getScheduleRoute, {
        params: { projectId },
        query: { ...scheduleQuery(filters), cursor: pageParam, limit: 100 },
      }),
    getNextPageParam: (last, pages) =>
      pages.length * 100 >= CAP ? undefined : (last.next_cursor ?? undefined),
  });
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = schedule;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const pages: ScheduleResponse[] = schedule.data?.pages ?? [];
  const total = pages[0]?.total ?? 0;
  const tasks = useMemo(() => pages.flatMap((p) => p.items), [pages]);
  const edges = useMemo(() => pages.flatMap((p) => p.dependencies), [pages]);
  const today = todayNumber();

  // The time range: every bar, marker and milestone target, and today, with a margin.
  const range = useMemo(() => {
    const days = [today];
    for (const t of tasks) {
      if (t.start) days.push(dayNumber(t.start));
      if (t.due) days.push(dayNumber(t.due));
    }
    for (const m of milestones) if (m.target_date) days.push(dayNumber(m.target_date));
    const margin = zoom === "day" ? 3 : zoom === "week" ? 7 : 30;
    return { from: Math.min(...days) - margin, to: Math.max(...days) + margin };
  }, [tasks, milestones, today, zoom]);
  const x = (day: number) => (day - range.from) * px;
  const width = (range.to - range.from + 1) * px;

  const scheduled = tasks.filter((t) => t.start !== null || t.due !== null);
  const unscheduled = tasks.filter((t) => t.start === null && t.due === null);
  const rows: Row[] = useMemo(() => {
    const out: Row[] = [];
    const groups = [
      ...milestones.map((m) => ({ id: m.id, name: m.name, target: m.target_date })),
      { id: "none", name: "No milestone", target: null },
    ];
    for (const g of groups) {
      const members = scheduled.filter((t) => (t.milestone_id ?? "none") === g.id);
      if (members.length === 0 && !(g.target && filters.milestone.includes(g.id))) continue;
      const isCollapsed = collapsed.has(g.id);
      out.push({
        kind: "group",
        key: `g-${g.id}`,
        group: { ...g, count: members.length, collapsed: isCollapsed },
      });
      if (!isCollapsed) for (const t of members) out.push({ kind: "task", key: t.id, task: t });
    }
    return out;
  }, [milestones, scheduled, collapsed, filters.milestone]);
  const rowOf = new Map(rows.flatMap((r, i) => (r.task ? [[r.task.id, i] as const] : [])));
  const byId = new Map(tasks.map((t) => [t.id, t]));

  /** Where a task's bar starts and ends (day numbers), or a single marker day. */
  function span(t: ScheduleTask): { from: number; to: number; marker: boolean } {
    if (t.start && t.due) {
      const a = dayNumber(t.start);
      const b = dayNumber(t.due);
      return { from: Math.min(a, b), to: Math.max(a, b), marker: false };
    }
    if (t.due) return { from: dayNumber(t.due), to: dayNumber(t.due), marker: true };
    const a = dayNumber(t.start as string);
    return { from: a, to: a, marker: false };
  }

  async function reschedule(t: ScheduleTask, delta: number) {
    const shift = (d: string | null) => (d ? isoDay(dayNumber(d) + delta) : null);
    const body = {
      ...(t.start_date ? { start_date: shift(t.start_date) } : {}),
      ...(t.due_date ? { due_date: shift(t.due_date) } : {}),
    };
    if (Object.keys(body).length === 0) {
      // A derived start only: dragging gives the task its first start date.
      Object.assign(body, { start_date: shift(t.start) });
    }
    setNotice(null);
    try {
      await api.call(updateTaskRoute, { params: { taskId: t.id }, body }, { ifMatch: t.version });
      const when = body.due_date ?? body.start_date;
      setNotice({ tone: "info", text: `Moved "${t.title}" to ${formatDate(when ?? null)}.` });
    } catch (err) {
      setNotice({
        tone: "error",
        text:
          errorCode(err) === "version_conflict"
            ? `"${t.title}" changed while you moved it; the chart shows its current dates.`
            : errorMessage(err),
      });
    } finally {
      await queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
    }
  }

  // Scroll so today is in view once the chart is drawn.
  const scrolled = useRef(false);
  useEffect(() => {
    if (scrolled.current || !scroller.current || tasks.length === 0) return;
    scroller.current.scrollLeft = Math.max(0, x(today) - 200);
    scrolled.current = true;
  });

  const zoomLink = (z: Zoom) => {
    const next = new URLSearchParams(search.toString());
    next.set("zoom", z);
    return `${pathname}?${next}`;
  };

  const months: { day: number; label: string }[] = [];
  for (let d = range.from; d <= range.to; d += 1) {
    const date = new Date(d * DAY_MS);
    if (date.getUTCDate() === 1 || d === range.from) months.push({ day: d, label: monthFormat.format(date) });
  }

  return (
    <section className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl">Gantt</h1>
        <nav aria-label="Zoom" className="flex items-center gap-1">
          {(["day", "week", "month"] as const).map((z) => (
            <Link
              key={z}
              href={zoomLink(z)}
              aria-current={zoom === z ? "page" : undefined}
              className={cn(
                "rounded-md px-3 py-1.5 text-sm capitalize",
                zoom === z ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent",
              )}
            >
              {z}
            </Link>
          ))}
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (scroller.current) scroller.current.scrollLeft = Math.max(0, x(today) - 200);
            }}
          >
            Today
          </Button>
        </nav>
      </div>
      <BoardFilterBar
        key={generation}
        projectId={projectId}
        filters={filters}
        withStatus
        set={set}
        clear={clear}
      />
      {notice ? (
        <Alert
          variant={notice.tone === "error" ? "destructive" : "default"}
          className="flex items-center justify-between"
        >
          <span>{notice.text}</span>
          <Button size="sm" variant="ghost" onClick={() => setNotice(null)}>
            Dismiss
          </Button>
        </Alert>
      ) : null}

      {schedule.isPending ? <Skeleton className="h-64" /> : null}
      {schedule.isError ? (
        <Alert variant="destructive" className="flex items-center justify-between">
          <span>The schedule could not be loaded ({errorCode(schedule.error) ?? "network"}).</span>
          <Button size="sm" variant="outline" onClick={() => schedule.refetch()}>
            Retry
          </Button>
        </Alert>
      ) : null}
      {schedule.data && total > CAP ? (
        <Alert>
          This project has {total} tasks. Pick a milestone to draw the chart (it draws {CAP} at most).
        </Alert>
      ) : null}
      {schedule.data && scheduled.length === 0 ? (
        <div className="grid justify-items-start gap-1 rounded-md border p-6 text-sm">
          <p>Nothing to schedule.</p>
          <p className="text-muted-foreground">Tasks with a start or due date appear here.</p>
        </div>
      ) : null}

      {schedule.data && scheduled.length > 0 ? (
        <div className="grid grid-cols-[16rem_1fr] overflow-hidden rounded-md border bg-card text-sm">
          <ul aria-label="Schedule" className="border-r">
            <li className="flex h-8 items-center border-b px-3 text-xs text-muted-foreground">Task</li>
            {rows.map((r) =>
              r.group ? (
                <li
                  key={r.key}
                  className="flex items-center border-b bg-muted/50 px-2"
                  style={{ height: ROW }}
                >
                  <button
                    type="button"
                    className="flex min-w-0 items-center gap-1 font-medium"
                    aria-expanded={!r.group.collapsed}
                    onClick={() => {
                      const id = r.group?.id as string;
                      setCollapsed((prev) => {
                        const next = new Set(prev);
                        if (next.has(id)) next.delete(id);
                        else next.add(id);
                        return next;
                      });
                    }}
                  >
                    {r.group.collapsed ? "▸" : "▾"} <span className="truncate">{r.group.name}</span>
                  </button>
                  <span className="ml-auto pl-2 text-xs text-muted-foreground">
                    {r.group.target
                      ? `◆ ${dayFormat.format(new Date(`${r.group.target}T00:00:00Z`))} · `
                      : ""}
                    {r.group.count}
                  </span>
                </li>
              ) : (
                <TaskLabel key={r.key} task={r.task as ScheduleTask} href={sheetHref(r.key)} today={today} />
              ),
            )}
          </ul>
          <div ref={scroller} className="overflow-x-auto">
            <div className="relative" style={{ width, height: 32 + rows.length * ROW }}>
              <div className="absolute inset-x-0 top-0 h-8 border-b" aria-hidden="true">
                {months.map((m) => (
                  <span
                    key={m.day}
                    className="absolute top-0 flex h-8 items-center border-l pl-1 text-xs text-muted-foreground"
                    style={{ left: x(m.day) }}
                  >
                    {m.label}
                  </span>
                ))}
              </div>
              <div
                data-testid="today-line"
                aria-hidden="true"
                className="absolute top-0 bottom-0 border-l-2 border-dashed border-primary"
                style={{ left: x(today) }}
                title={`Today, ${dayFormat.format(new Date(today * DAY_MS))}`}
              />
              {rows.map((r, i) =>
                r.group?.target ? (
                  <span
                    key={`marker-${r.key}`}
                    role="img"
                    aria-label={`${r.group.name} target ${formatDate(r.group.target)}`}
                    className="absolute -translate-x-1/2 text-base leading-none text-foreground"
                    style={{ left: x(dayNumber(r.group.target)), top: 32 + i * ROW + 8 }}
                    title={`${r.group.name}: target ${formatDate(r.group.target)}`}
                  >
                    ◆
                  </span>
                ) : null,
              )}
              <Links
                edges={edges}
                rowOf={rowOf}
                byId={byId}
                span={span}
                x={x}
                px={px}
                width={width}
                height={32 + rows.length * ROW}
              />
              {rows.map((r, i) =>
                r.task ? (
                  <BarView
                    key={r.key}
                    task={r.task}
                    top={32 + i * ROW}
                    span={span(r.task)}
                    x={x}
                    px={px}
                    href={sheetHref(r.task.id)}
                    lock={dragLock(r.task, canWrite)}
                    overdue={isOverdue(r.task, today)}
                    onLocked={(reason) =>
                      setNotice({ tone: "error", text: `🔒 Can't move ${r.task?.title}: ${reason}` })
                    }
                    onMove={(delta) => reschedule(r.task as ScheduleTask, delta)}
                  />
                ) : null,
              )}
            </div>
          </div>
        </div>
      ) : null}

      {schedule.data && unscheduled.length > 0 ? (
        <section aria-label="Unscheduled" className="grid gap-2 rounded-md border p-3 text-sm">
          <h2 className="font-medium">Unscheduled · {unscheduled.length}</h2>
          <p className="text-xs text-muted-foreground">No start or due date.</p>
          <ul className="flex flex-wrap gap-x-4 gap-y-1">
            {unscheduled.map((t) => (
              <li key={t.id}>
                <Link href={sheetHref(t.id)} className="hover:underline">
                  {t.external_id ? <span className="font-mono text-xs">{t.external_id} </span> : null}
                  {t.title}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <p className="text-xs text-muted-foreground">
        Solid bar: start → due · hatched: start derived from the first move to in progress · ▼ due date only ·
        ◆ milestone target · dashed line: today · arrow: blocking → blocked · ⛔ blocked · ⚠ overdue. Drag a
        platform task&apos;s bar to move its dates.
      </p>
      <TaskSheet />
    </section>
  );
}

function TaskLabel({ task, href, today }: { task: ScheduleTask; href: string; today: number }) {
  return (
    <li className="flex items-center gap-1.5 border-b px-3" style={{ height: ROW }} data-task={task.id}>
      <Link href={href} className="min-w-0 truncate hover:underline" title={task.title}>
        {task.external_id ? (
          <span className="font-mono text-xs text-muted-foreground">{task.external_id} </span>
        ) : null}
        {task.title}
      </Link>
      {task.is_blocked ? <span className="shrink-0 text-xs text-status-blocked">⛔ blocked</span> : null}
      {isOverdue(task, today) ? (
        <span className="shrink-0 text-xs text-status-blocked">⚠ overdue</span>
      ) : null}
      {task.source.type !== "platform" ? (
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
          ⎇ {task.source.repository?.name ?? task.source.type}
        </span>
      ) : null}
    </li>
  );
}

/** One bar (or ▼ marker): a link to the task sheet that a pointer drag reschedules when it is not locked. */
function BarView({
  task,
  top,
  span,
  x,
  px,
  href,
  lock,
  overdue,
  onLocked,
  onMove,
}: {
  task: ScheduleTask;
  top: number;
  span: { from: number; to: number; marker: boolean };
  x: (day: number) => number;
  px: number;
  href: string;
  lock: string | null;
  overdue: boolean;
  onLocked: (reason: string) => void;
  onMove: (delta: number) => Promise<void>;
}) {
  const router = useRouter();
  const drag = useRef<{ startX: number; moved: boolean } | null>(null);
  // A drag ends in a click; that click must not open the sheet.
  const dragged = useRef(false);
  const [offset, setOffset] = useState(0);
  const delta = Math.round(offset / px);
  const derived = task.start_derivation === "first_in_progress";
  const dates = span.marker
    ? `due ${formatDate(task.due)}`
    : `${formatDate(task.start)}${derived ? " (derived: first move to in progress)" : ""} → ${
        task.due ? formatDate(task.due) : "no due date"
      }`;
  const tooltip = [
    task.title,
    label(task.status),
    dates,
    task.is_blocked ? "blocked" : null,
    overdue ? "overdue" : null,
    lock ? `🔒 ${lock}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  function down(e: PointerEvent) {
    if (e.button !== 0) return;
    drag.current = { startX: e.clientX, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    if (!drag.current) return;
    const dx = e.clientX - drag.current.startX;
    if (Math.abs(dx) > 4) drag.current.moved = true;
    if (drag.current.moved && !lock) setOffset(dx);
  }
  function up() {
    const d = drag.current;
    drag.current = null;
    if (!d?.moved) return;
    dragged.current = true;
    setOffset(0);
    if (lock) {
      onLocked(lock);
      return;
    }
    if (delta !== 0) void onMove(delta);
  }

  const left = x(span.from) + offset;
  const common = {
    "aria-label": `${task.title}: ${dates}${task.is_blocked ? ", blocked" : ""}${overdue ? ", overdue" : ""}`,
    title: tooltip,
    "data-locked": lock !== null,
    // The browser's own link drag would cancel the pointer drag.
    draggable: false,
    onPointerDown: down,
    onPointerMove: move,
    onPointerUp: up,
    onClick: (e: MouseEvent) => {
      e.preventDefault();
      if (dragged.current) dragged.current = false;
      else router.push(href);
    },
  };
  if (span.marker) {
    return (
      <a
        href={href}
        {...common}
        className={cn(
          "absolute -translate-x-1/2 touch-none select-none text-base leading-none",
          lock ? "cursor-pointer" : "cursor-grab",
          overdue || task.is_blocked ? "text-status-blocked" : "text-foreground",
        )}
        style={{ left: left + px / 2, top: top + 8 }}
      >
        ▼
      </a>
    );
  }
  return (
    <a
      href={href}
      {...common}
      className={cn(
        "absolute h-5 touch-none select-none rounded-sm",
        BAR_TONE[task.status],
        lock ? "cursor-pointer" : "cursor-grab",
        (task.is_blocked || overdue) && "outline-2 outline-offset-1 outline-[color:var(--status-blocked)]",
        task.status === "done" && "opacity-70",
      )}
      style={{
        left,
        top: top + 6,
        width: Math.max(px, (span.to - span.from + 1) * px),
        ...(derived
          ? {
              backgroundImage:
                "repeating-linear-gradient(135deg, transparent 0 4px, rgba(255,255,255,0.45) 4px 8px)",
            }
          : {}),
      }}
    >
      {offset !== 0 && delta !== 0 ? (
        <span className="absolute -top-5 left-0 rounded-sm bg-foreground px-1 text-xs whitespace-nowrap text-background">
          {delta > 0 ? "+" : ""}
          {delta} d
        </span>
      ) : null}
    </a>
  );
}

/** Dependency arrows: blocking bar end → blocked bar start; outlined when the blocked task starts first. */
function Links({
  edges,
  rowOf,
  byId,
  span,
  x,
  px,
  width,
  height,
}: {
  edges: ScheduleResponse["dependencies"];
  rowOf: Map<string, number>;
  byId: Map<string, ScheduleTask>;
  span: (t: ScheduleTask) => { from: number; to: number; marker: boolean };
  x: (day: number) => number;
  px: number;
  width: number;
  height: number;
}) {
  const paths = edges.flatMap((e) => {
    const a = byId.get(e.blocking_task_id);
    const b = byId.get(e.blocked_task_id);
    const ra = rowOf.get(e.blocking_task_id);
    const rb = rowOf.get(e.blocked_task_id);
    if (!a || !b || ra === undefined || rb === undefined) return [];
    const sa = span(a);
    const sb = span(b);
    const x1 = x(sa.to) + px;
    const y1 = 32 + ra * ROW + ROW / 2;
    const x2 = x(sb.from);
    const y2 = 32 + rb * ROW + ROW / 2;
    const conflict = sb.from <= sa.to;
    const elbow = Math.max(x1 + 6, x2 - 6);
    return [
      {
        key: `${e.blocking_task_id}-${e.blocked_task_id}`,
        d: `M ${x1} ${y1} H ${elbow} V ${y2} H ${x2}`,
        conflict,
        label: `${a.title} blocks ${b.title}`,
      },
    ];
  });
  return (
    <svg
      className="pointer-events-none absolute inset-0"
      width={width}
      height={height}
      role="img"
      aria-label={`${paths.length} dependency links`}
    >
      <defs>
        <marker
          id="gantt-arrow"
          viewBox="0 0 6 6"
          refX="5"
          refY="3"
          markerWidth="6"
          markerHeight="6"
          orient="auto"
        >
          <path d="M0,0 L6,3 L0,6 z" fill="currentColor" />
        </marker>
      </defs>
      {paths.map((p) => (
        <path
          key={p.key}
          d={p.d}
          fill="none"
          strokeWidth={p.conflict ? 2 : 1.5}
          className={p.conflict ? "text-status-blocked" : "text-muted-foreground"}
          stroke="currentColor"
          markerEnd="url(#gantt-arrow)"
          data-dependency={p.key}
        >
          <title>{p.label}</title>
        </path>
      ))}
    </svg>
  );
}
