"use client";

import { getProjectRoute, listTasksRoute, type ProjectDetail, type Task } from "@pip/contracts";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorCode } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { StatusPill } from "./status-pill";

const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 0 });

/**
 * The project page of the shell (T-070): headline figures and the latest tasks. Its queries sit under the
 * project's key, so every change on the project's stream refreshes them. The full PM overview is T-077.
 */
export function ProjectOverview() {
  const { projectId } = useParams<{ projectId: string }>();
  const project = useQuery<ProjectDetail>({
    queryKey: [...projectKey(projectId), "detail"],
    queryFn: () => api.call(getProjectRoute, { params: { projectId } }),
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
  return (
    <section className="grid gap-6">
      <header className="grid gap-1">
        <h1 className="text-2xl">{p.name}</h1>
        {p.description ? <p className="text-muted-foreground">{p.description}</p> : null}
      </header>
      <div className="grid gap-3 sm:grid-cols-3">
        <Figure
          label="Progress"
          value={p.progress ? percent.format(p.progress.value) : "—"}
          note={p.progress?.rule_name}
        />
        <Figure label="Open tasks" value={String(p.task_counts.open)} />
        <Figure label="Blocked" value={String(p.task_counts.blocked)} />
      </div>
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
                <span className="min-w-0 flex-1 truncate">{t.title}</span>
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

function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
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
