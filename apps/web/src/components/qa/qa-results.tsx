"use client";

import { fileQaBugRoute, type ListQaResultsQuery, listQaResultsRoute, type QaResult } from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { Panel } from "@/components/tasks/panel";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { cn } from "@/lib/utils";
import { RecordResult } from "./record-result";
import { outcomeLabel, outcomeTone } from "./shared";

type Filter = Partial<
  Pick<ListQaResultsQuery, "task_id" | "requirement_id" | "bug_task_id" | "result"> & { regression: "true" }
>;

/**
 * A panel of QA results (FR-6.4, OQ-164): each with its outcome, regression mark (OQ-165), what it tested, the
 * tester and the bug filed from it, or *File bug* on a failed one (OQ-163).
 */
export function QaResults({
  projectId,
  base,
  title,
  filter,
  empty,
  aside,
  label,
}: {
  projectId: string;
  base: string;
  title: string;
  filter: Filter;
  empty: string;
  aside?: ReactNode;
  /** The list's accessible name; defaults to the title. */
  label?: string;
}) {
  const results = useQuery({
    queryKey: [...projectKey(projectId), "qa-results", filter],
    queryFn: () => api.call(listQaResultsRoute, { params: { projectId }, query: { ...filter, limit: 100 } }),
  });
  const items = results.data?.items ?? [];

  return (
    <Panel title={title} aside={aside}>
      {results.isPending ? <Skeleton className="h-10" /> : null}
      {results.isError ? <Alert variant="destructive">QA results could not be loaded.</Alert> : null}
      {results.data && items.length === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : null}
      {items.length > 0 ? (
        <ul className="grid gap-2" aria-label={label ?? title}>
          {items.map((r) => (
            <ResultRow key={r.id} result={r} projectId={projectId} base={base} />
          ))}
        </ul>
      ) : null}
    </Panel>
  );
}

function ResultRow({ result: r, projectId, base }: { result: QaResult; projectId: string; base: string }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  async function fileBug() {
    setError(null);
    try {
      await api.call(fileQaBugRoute, { params: { qaResultId: r.id }, body: {} });
      await queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <li className="grid gap-1 rounded-md border p-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge className={cn("border-current bg-card", outcomeTone(r.result))}>{outcomeLabel(r)}</Badge>
        {r.regression ? (
          <Badge className="border-destructive bg-card text-destructive">regression</Badge>
        ) : null}
        <span className="font-medium">{r.title}</span>
        {r.task ? (
          <Link href={`${base}/tasks/${r.task.id}`} className="text-xs hover:underline">
            {r.task.external_id ? <span className="font-mono">{r.task.external_id} </span> : null}
            {r.task.title}
          </Link>
        ) : null}
        {r.requirement ? (
          <Link href={`${base}/requirements/${r.requirement.id}`} className="text-xs hover:underline">
            <span className="font-mono">{r.requirement.code}</span> {r.requirement.title}
          </Link>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>
          {r.tested_at
            ? `tested by ${r.tester?.name ?? "unknown"} on ${new Date(r.tested_at).toLocaleString("en")}`
            : `added on ${new Date(r.created_at).toLocaleDateString("en")}`}
        </span>
        {r.bug ? (
          <span>
            Bug:{" "}
            <Link href={`${base}/tasks/${r.bug.id}`} className="text-foreground hover:underline">
              {r.bug.title}
            </Link>{" "}
            ({r.bug.status.replace("_", " ")})
          </span>
        ) : null}
        {r.can_file_bug ? (
          <Button size="sm" variant="outline" onClick={fileBug}>
            File bug
          </Button>
        ) : null}
        {r.can_edit ? <RecordResult projectId={projectId} target={{ result: r }} trigger="Complete" /> : null}
      </div>
      {r.notes ? <p className="whitespace-pre-wrap text-xs">{r.notes}</p> : null}
      {error ? <Alert variant="destructive">{error}</Alert> : null}
    </li>
  );
}
