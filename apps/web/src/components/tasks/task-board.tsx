"use client";

import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { BoardFilterBar } from "./board-filters";
import { KanbanView } from "./kanban";
import { NewTask } from "./new-task";
import { hasFilters, readFilters } from "./shared";
import { TaskListView } from "./task-list";
import { TaskSheet, useSheetHref } from "./task-sheet";
import { useProject } from "./use-project-data";

/**
 * S-08 task board (AC-9, AC-10, AC-20, FR-5.12, D-006): every task of the project across its repositories, as a
 * list or a Kanban board. View, filters and sort live in the query string; writers create platform tasks here.
 * Reading it needs no Git access: everything comes from the platform's REST API. A row or card opens the task as a
 * side sheet over the board (`?task=<id>`, T-123).
 */
export function TaskBoard() {
  const { orgSlug, projectId } = useParams<{ orgSlug: string; projectId: string }>();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const view = search.get("view") === "kanban" ? "kanban" : "list";
  const sort = search.get("sort") ?? "-updated_at";
  const filters = readFilters(search);
  const base = `/${orgSlug}/p/${projectId}`;
  const { can } = useProject(projectId);
  const taskHref = useSheetHref();
  const canWrite = can("task.write");
  // Remounts the filter bar so its text inputs empty when the filters are cleared.
  const [generation, setGeneration] = useState(0);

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
    if (view === "kanban") next.set("view", "kanban");
    setGeneration((g) => g + 1);
    replace(next);
  }
  const viewHref = (v: "list" | "kanban") => {
    const next = new URLSearchParams(search.toString());
    next.set("view", v);
    if (v === "kanban") next.delete("status");
    return `${pathname}?${next}`;
  };

  const empty = hasFilters(filters) ? (
    <div className="grid justify-items-start gap-2 rounded-md border p-6 text-sm">
      <p>No tasks match.</p>
      <Button variant="outline" size="sm" onClick={clear}>
        Clear filters
      </Button>
    </div>
  ) : (
    <div className="grid justify-items-start gap-2 rounded-md border p-6 text-sm">
      <p>No tasks yet.</p>
      <p className="text-muted-foreground">
        Create a platform task, or{" "}
        <Link href={`${base}/settings/repositories`} className="text-primary hover:underline">
          register a repository
        </Link>{" "}
        to synchronize its tasks.
      </p>
    </div>
  );

  return (
    <section className="grid gap-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl">Board</h1>
        {canWrite ? <NewTask projectId={projectId} /> : null}
      </div>
      <nav aria-label="Board view" className="flex gap-1">
        {(["list", "kanban"] as const).map((v) => (
          <Link
            key={v}
            href={viewHref(v)}
            aria-current={view === v ? "page" : undefined}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm",
              view === v ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent",
            )}
          >
            {v === "list" ? "List" : "Kanban"}
          </Link>
        ))}
      </nav>
      <BoardFilterBar
        key={generation}
        projectId={projectId}
        filters={filters}
        withStatus={view === "list"}
        set={set}
        clear={clear}
      />
      {view === "list" ? (
        <TaskListView
          projectId={projectId}
          taskHref={taskHref}
          filters={filters}
          sort={sort}
          setSort={(s) => set("sort", s === "-updated_at" ? null : s)}
          empty={empty}
        />
      ) : (
        <KanbanView projectId={projectId} taskHref={taskHref} filters={filters} canWrite={canWrite} />
      )}
      <TaskSheet />
    </section>
  );
}
