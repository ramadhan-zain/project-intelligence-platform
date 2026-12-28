"use client";

import { type CanonicalTaskStatus, listTasksRoute, type Task, updateTaskRoute } from "@pip/contracts";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type DragEvent, type KeyboardEvent, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorCode, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { cn } from "@/lib/utils";
import { AgentBadge, BlockedMarker, SourceBadge } from "./markers";
import { type BoardFilters, filterQuery, formatDate, label, STATUSES, statusLock } from "./shared";

/** A move on its way to the API: the card shows in its new column until the board refetches. */
interface PendingMove {
  task: Task;
  to: CanonicalTaskStatus;
}

/**
 * S-08 Kanban view (FR-5.12, D-006): one column per canonical status, each loaded on its own, 50 cards newest
 * first with "Load more" and the column's total (OQ-047); the board's filters apply to every column. A card moves
 * by drag or by its move handle (Space to pick up, ← / → to choose the column, Space to drop, Escape to cancel) only when
 * the caller may change its status: a source-owned card is refused with the reason (FR-8.3). The project stream
 * refreshes every viewer's board after a move (FR-9.13).
 */
export function KanbanView({
  projectId,
  taskHref,
  filters,
  canWrite,
}: {
  projectId: string;
  taskHref: (taskId: string) => string;
  filters: BoardFilters;
  canWrite: boolean;
}) {
  const queryClient = useQueryClient();
  const [dragging, setDragging] = useState<Task | null>(null);
  const [picked, setPicked] = useState<{ task: Task; to: CanonicalTaskStatus } | null>(null);
  const [pending, setPending] = useState<PendingMove | null>(null);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  async function move(task: Task, to: CanonicalTaskStatus) {
    if (task.status === to) return;
    const lock = statusLock(task, canWrite);
    if (lock) {
      setNotice({ tone: "error", text: `🔒 Can't move ${task.external_id ?? task.title}: ${lock}` });
      return;
    }
    setPending({ task, to });
    setNotice(null);
    try {
      await api.call(
        updateTaskRoute,
        { params: { taskId: task.id }, body: { status: to } },
        { ifMatch: task.version },
      );
      setNotice({ tone: "info", text: `Moved "${task.title}" to ${label(to)}.` });
    } catch (err) {
      const code = errorCode(err);
      setNotice({
        tone: "error",
        text:
          code === "version_conflict"
            ? `"${task.title}" changed while you moved it; the board shows its current status.`
            : errorMessage(err),
      });
    } finally {
      await queryClient.invalidateQueries({ queryKey: [...projectKey(projectId), "tasks"] });
      setPending(null);
    }
  }

  function onDragStart(event: DragEvent, task: Task) {
    const lock = statusLock(task, canWrite);
    if (lock) {
      event.preventDefault();
      setNotice({ tone: "error", text: `🔒 Can't move ${task.external_id ?? task.title}: ${lock}` });
      return;
    }
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", task.id);
    setDragging(task);
  }

  /** The card's move handle: pick up, then press again to drop where ← / → chose (Space or Enter, or a click). */
  function onHandle(task: Task) {
    if (picked?.task.id === task.id) {
      setPicked(null);
      void move(task, picked.to);
      return;
    }
    const lock = statusLock(task, canWrite);
    if (lock) {
      setNotice({ tone: "error", text: `🔒 Can't move ${task.external_id ?? task.title}: ${lock}` });
      return;
    }
    setPicked({ task, to: task.status });
    setNotice({
      tone: "info",
      text: `Picked up "${task.title}". Use ← / → to choose a column, Space to drop.`,
    });
  }

  function onCardKey(event: KeyboardEvent, task: Task) {
    if (picked?.task.id === task.id && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      const i = STATUSES.indexOf(picked.to) + (event.key === "ArrowLeft" ? -1 : 1);
      const to = STATUSES[Math.min(Math.max(i, 0), STATUSES.length - 1)] as CanonicalTaskStatus;
      setPicked({ task, to });
      setNotice({ tone: "info", text: `"${task.title}" → ${label(to)}. Space to drop, Escape to cancel.` });
    } else if (event.key === "Escape" && picked) {
      setPicked(null);
      setNotice({ tone: "info", text: "Move cancelled." });
    }
  }

  return (
    <div className="grid gap-2">
      <div aria-live="polite" className="min-h-0">
        {notice ? (
          <Alert
            variant={notice.tone === "error" ? "destructive" : undefined}
            className="flex items-center justify-between"
          >
            <span>{notice.text}</span>
            <Button size="sm" variant="ghost" onClick={() => setNotice(null)}>
              Dismiss
            </Button>
          </Alert>
        ) : null}
      </div>
      <div className="flex gap-3 overflow-x-auto pb-2">
        {STATUSES.map((status) => (
          <Column
            key={status}
            status={status}
            projectId={projectId}
            taskHref={taskHref}
            filters={filters}
            canWrite={canWrite}
            dragging={dragging}
            pending={pending}
            target={picked?.to === status ? picked.task : null}
            pickedId={picked?.task.id ?? null}
            onDragStart={onDragStart}
            onDragEnd={() => setDragging(null)}
            onDrop={(task) => {
              setDragging(null);
              void move(task, status);
            }}
            onHandle={onHandle}
            onCardKey={onCardKey}
          />
        ))}
      </div>
    </div>
  );
}

function Column({
  status,
  projectId,
  taskHref,
  filters,
  canWrite,
  dragging,
  pending,
  target,
  pickedId,
  onDragStart,
  onDragEnd,
  onDrop,
  onHandle,
  onCardKey,
}: {
  status: CanonicalTaskStatus;
  projectId: string;
  taskHref: (taskId: string) => string;
  filters: BoardFilters;
  canWrite: boolean;
  dragging: Task | null;
  pending: PendingMove | null;
  target: Task | null;
  pickedId: string | null;
  onDragStart: (event: DragEvent, task: Task) => void;
  onDragEnd: () => void;
  onDrop: (task: Task) => void;
  onHandle: (task: Task) => void;
  onCardKey: (event: KeyboardEvent, task: Task) => void;
}) {
  const [over, setOver] = useState(false);
  const tasks = useInfiniteQuery({
    queryKey: [...projectKey(projectId), "tasks", "column", status, filters],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.call(listTasksRoute, {
        params: { projectId },
        query: { ...filterQuery(filters, false), status: [status], cursor: pageParam, limit: 50 },
      }),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const loaded = tasks.data?.pages.flatMap((p) => p.items) ?? [];
  const total = tasks.data?.pages[0]?.total ?? loaded.length;
  // The pending move shows in its new column and leaves its old one.
  const items = [
    ...(pending?.to === status && pending.task.status !== status ? [pending.task] : []),
    ...loaded.filter((t) => !(pending?.task.id === t.id && pending.to !== status)),
  ];
  const accepts = dragging !== null && dragging.status !== status;
  const name = label(status);

  return (
    <section
      aria-label={`${name} column`}
      data-status={status}
      className={cn(
        "grid w-64 shrink-0 content-start gap-2 rounded-md border bg-muted/40 p-2",
        over && accepts && "border-primary ring-2 ring-primary/40",
        target && "border-primary",
      )}
      onDragOver={(e) => {
        if (!accepts) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (dragging && accepts) onDrop(dragging);
      }}
    >
      <h2 className="flex items-center justify-between text-sm font-medium">
        <span className={cn(status === "blocked" && "text-status-blocked")}>
          {status === "blocked" ? "⛔ " : ""}
          {name}
        </span>
        <span className="text-muted-foreground">
          {total}
          <span className="sr-only"> tasks</span>
        </span>
      </h2>
      {target ? (
        <p className="rounded-sm border border-dashed border-primary p-2 text-xs text-primary">
          drop here · status → {name}
        </p>
      ) : null}
      {tasks.isPending ? <Skeleton className="h-16" /> : null}
      {tasks.isError ? (
        <Alert variant="destructive" className="text-xs">
          This column could not be loaded.{" "}
          <button type="button" className="underline" onClick={() => tasks.refetch()}>
            Retry
          </button>
        </Alert>
      ) : null}
      <ul className="grid gap-2" aria-label={`${name} tasks`}>
        {items.map((t) => (
          <Card
            key={t.id}
            task={t}
            href={taskHref(t.id)}
            lock={statusLock(t, canWrite)}
            picked={pickedId === t.id}
            moving={pending?.task.id === t.id}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onHandle={onHandle}
            onKeyDown={onCardKey}
          />
        ))}
      </ul>
      {tasks.hasNextPage ? (
        <Button variant="ghost" size="sm" onClick={() => tasks.fetchNextPage()}>
          + {total - loaded.length} more · Load more
        </Button>
      ) : null}
    </section>
  );
}

function Card({
  task,
  href,
  lock,
  picked,
  moving,
  onDragStart,
  onDragEnd,
  onHandle,
  onKeyDown,
}: {
  task: Task;
  href: string;
  lock: string | null;
  picked: boolean;
  moving: boolean;
  onDragStart: (event: DragEvent, task: Task) => void;
  onDragEnd: () => void;
  onHandle: (task: Task) => void;
  onKeyDown: (event: KeyboardEvent, task: Task) => void;
}) {
  const router = useRouter();
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the card's link and move handle are its keyboard paths
    <li
      draggable
      aria-label={task.title}
      data-locked={lock !== null}
      title={lock ?? undefined}
      className={cn(
        "grid gap-1 rounded-md border bg-card p-2 text-sm shadow-sm",
        lock ? "cursor-not-allowed border-dashed" : "cursor-grab",
        task.is_blocked && "border-l-4 border-l-[color:var(--status-blocked)]",
        picked && "ring-2 ring-primary",
        moving && "opacity-60",
      )}
      onDragStart={(e) => onDragStart(e, task)}
      onDragEnd={onDragEnd}
      onClick={(e) => {
        // The card opens the sheet; its link and move handle keep their own click.
        if (!(e.target as HTMLElement).closest("a, button")) router.push(href);
      }}
    >
      <span className="flex items-start justify-between gap-2">
        <Link href={href} className="font-medium hover:underline">
          {task.title}
        </Link>
        <button
          type="button"
          className="rounded-sm px-1 text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={lock ? `Can't move ${task.title}: ${lock}` : `Move ${task.title}`}
          aria-pressed={picked}
          onClick={() => onHandle(task)}
          onKeyDown={(e) => onKeyDown(e, task)}
        >
          {lock ? "🔒" : "⠿"}
        </button>
      </span>
      <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        {task.external_id ? <span>{task.external_id}</span> : null}
        <SourceBadge task={task} />
        <AgentBadge agent={task.agent} />
        {task.priority ? <span>{task.priority}</span> : null}
        {task.milestone ? <span>{task.milestone.name}</span> : null}
        {task.due_date ? <span>due {formatDate(task.due_date)}</span> : null}
      </span>
      <span className="flex flex-wrap items-center gap-1.5 text-xs">
        <BlockedMarker task={task} />
        {task.original_status && task.original_status.toLowerCase() !== task.status ? (
          <span className="text-muted-foreground">orig: "{task.original_status}"</span>
        ) : null}
        {task.assignee ? <span className="ml-auto">{task.assignee.name}</span> : null}
      </span>
    </li>
  );
}
