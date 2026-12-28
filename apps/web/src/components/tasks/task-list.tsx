"use client";

import {
  type ListTasksQuery,
  listTasksRoute,
  TASK_SORT_FIELDS,
  type Task,
  type UpdateTaskBody,
  updateTaskRoute,
} from "@pip/contracts";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, Td, Th } from "@/components/ui/table";
import { api, errorCode, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { cn } from "@/lib/utils";
import { AgentBadge, BlockedMarker, SourceBadge, TaskStatus } from "./markers";
import { type BoardFilters, filterQuery, formatDate, label, PRIORITIES } from "./shared";
import { useProjectChoices } from "./use-project-data";

const SORTS = TASK_SORT_FIELDS.flatMap((f) => [`-${f}`, f]);

type Person = { id: string; name: string };

/**
 * S-08 list view (R-10): standard cursor, 50 a page, filters and sort from the query string (OQ-047). A row opens
 * the task sheet; assignee and priority change in the row where `editable_fields` allows (T-123).
 */
export function TaskListView({
  projectId,
  taskHref,
  filters,
  sort,
  setSort,
  empty,
}: {
  projectId: string;
  taskHref: (taskId: string) => string;
  filters: BoardFilters;
  sort: string;
  setSort: (sort: string) => void;
  empty: React.ReactNode;
}) {
  const tasks = useInfiniteQuery({
    queryKey: [...projectKey(projectId), "tasks", "list", filters, sort],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.call(listTasksRoute, {
        params: { projectId },
        query: {
          ...filterQuery(filters, true),
          cursor: pageParam,
          limit: 50,
          sort: sort as ListTasksQuery["sort"],
        },
      }),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const items = tasks.data?.pages.flatMap((p) => p.items) ?? [];
  const total = tasks.data?.pages[0]?.total ?? items.length;
  const queryClient = useQueryClient();
  const { people } = useProjectChoices(projectId);
  const [problem, setProblem] = useState<string | null>(null);

  // Versions of the caller's own saves, so a second inline edit before the list refetches is not stale.
  const saved = useRef(new Map<string, number>());

  async function save(task: Task, patch: UpdateTaskBody) {
    setProblem(null);
    try {
      const updated = await api.call(
        updateTaskRoute,
        { params: { taskId: task.id }, body: patch },
        { ifMatch: Math.max(task.version, saved.current.get(task.id) ?? 0) },
      );
      saved.current.set(task.id, updated.version);
    } catch (err) {
      setProblem(
        errorCode(err) === "version_conflict"
          ? `"${task.title}" changed since the list loaded; the row shows its current values.`
          : errorMessage(err),
      );
    } finally {
      await queryClient.invalidateQueries({ queryKey: [...projectKey(projectId), "tasks"] });
    }
  }

  if (tasks.isPending) return <Skeleton className="h-40" />;
  if (tasks.isError) {
    return (
      <Alert variant="destructive" className="flex items-center justify-between">
        <span>Tasks could not be loaded ({errorCode(tasks.error) ?? "network"}).</span>
        <Button size="sm" variant="outline" onClick={() => tasks.refetch()}>
          Retry
        </Button>
      </Alert>
    );
  }
  if (items.length === 0) return <>{empty}</>;

  return (
    <div className="grid gap-2">
      {problem ? (
        <Alert variant="destructive" className="flex items-center justify-between">
          <span>{problem}</span>
          <Button size="sm" variant="ghost" onClick={() => setProblem(null)}>
            Dismiss
          </Button>
        </Alert>
      ) : null}
      <div className="flex justify-end">
        <NativeSelect aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value)}>
          {SORTS.map((s) => (
            <option key={s} value={s}>
              {label(s.replace("-", ""))} {s.startsWith("-") ? "↓" : "↑"}
            </option>
          ))}
        </NativeSelect>
      </div>
      <Table aria-label="Tasks">
        <thead>
          <tr>
            <Th>Task</Th>
            <Th>Status</Th>
            <Th>Source</Th>
            <Th>Assignee</Th>
            <Th>Priority</Th>
            <Th>Milestone</Th>
            <Th>Due</Th>
          </tr>
        </thead>
        <tbody>
          {items.map((t) => (
            <TaskRow key={t.id} task={t} href={taskHref(t.id)} people={people} onSave={save} />
          ))}
        </tbody>
      </Table>
      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>
          {items.length} of {total}
        </span>
        {tasks.hasNextPage ? (
          <Button variant="outline" size="sm" onClick={() => tasks.fetchNextPage()}>
            Load more
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function TaskRow({
  task,
  href,
  people,
  onSave,
}: {
  task: Task;
  href: string;
  people: Person[];
  onSave: (task: Task, patch: UpdateTaskBody) => Promise<void>;
}) {
  const router = useRouter();
  const editable = (field: "assignee_id" | "priority") => task.editable_fields.includes(field);
  return (
    <tr
      className={cn(
        "cursor-pointer hover:bg-accent/40",
        task.is_blocked && "bg-[color:var(--status-blocked)]/5",
      )}
      data-blocked={task.is_blocked}
      onClick={(e) => {
        // The row opens the sheet; its link and inline controls keep their own click.
        if (!(e.target as HTMLElement).closest("a, button, select, input")) router.push(href);
      }}
    >
      <Td>
        <Link href={href} className="font-medium hover:underline">
          {task.title}
        </Link>
        <span className="ml-2 inline-flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          {task.external_id}
          <AgentBadge agent={task.agent} />
          <BlockedMarker task={task} />
          {task.labels.map((l) => (
            <span key={l} className="rounded-sm bg-muted px-1">
              {l}
            </span>
          ))}
        </span>
      </Td>
      <Td>
        <TaskStatus task={task} />
      </Td>
      <Td>
        <SourceBadge task={task} />
      </Td>
      <Td>
        {editable("assignee_id") ? (
          <NativeSelect
            aria-label={`Assignee of ${task.title}`}
            className="h-7"
            value={task.assignee?.id ?? ""}
            onChange={(e) => void onSave(task, { assignee_id: e.target.value || null })}
          >
            <option value="">Unassigned</option>
            {task.assignee && !people.some((p) => p.id === task.assignee?.id) ? (
              <option value={task.assignee.id}>{task.assignee.name}</option>
            ) : null}
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
        ) : (
          (task.assignee?.name ?? <span className="text-muted-foreground">Unassigned</span>)
        )}
      </Td>
      <Td>
        {editable("priority") ? (
          <NativeSelect
            aria-label={`Priority of ${task.title}`}
            className="h-7"
            value={task.priority ?? ""}
            onChange={(e) => void onSave(task, { priority: (e.target.value || null) as Task["priority"] })}
          >
            <option value="">—</option>
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </NativeSelect>
        ) : (
          (task.priority ?? "—")
        )}
      </Td>
      <Td>{task.milestone?.name ?? "—"}</Td>
      <Td>{formatDate(task.due_date)}</Td>
    </tr>
  );
}
