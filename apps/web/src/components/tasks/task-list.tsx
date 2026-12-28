"use client";

import { type ListTasksQuery, listTasksRoute, TASK_SORT_FIELDS, type Task } from "@pip/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, Td, Th } from "@/components/ui/table";
import { api, errorCode } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { cn } from "@/lib/utils";
import { AgentBadge, BlockedMarker, SourceBadge, TaskStatus } from "./markers";
import { type BoardFilters, filterQuery, formatDate, label } from "./shared";

const SORTS = TASK_SORT_FIELDS.flatMap((f) => [`-${f}`, f]);

/** S-08 list view (R-10): standard cursor, 50 a page, filters and sort from the query string (OQ-047). */
export function TaskListView({
  projectId,
  base,
  filters,
  sort,
  setSort,
  empty,
}: {
  projectId: string;
  base: string;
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
            <TaskRow key={t.id} task={t} href={`${base}/tasks/${t.id}`} />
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

function TaskRow({ task, href }: { task: Task; href: string }) {
  return (
    <tr
      className={cn(task.is_blocked && "bg-[color:var(--status-blocked)]/5")}
      data-blocked={task.is_blocked}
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
      <Td>{task.assignee?.name ?? <span className="text-muted-foreground">Unassigned</span>}</Td>
      <Td>{task.priority ?? "—"}</Td>
      <Td>{task.milestone?.name ?? "—"}</Td>
      <Td>{formatDate(task.due_date)}</Td>
    </tr>
  );
}
