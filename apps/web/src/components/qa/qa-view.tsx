"use client";

import { listQaQueueRoute, QA_RESULT_OUTCOMES, type QaQueueItem } from "@pip/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { StatusPill } from "@/components/projects/status-pill";
import { Panel } from "@/components/tasks/panel";
import { useProject } from "@/components/tasks/use-project-data";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { cn } from "@/lib/utils";
import { QaResults } from "./qa-results";
import { RecordResult } from "./record-result";
import { outcomeTone } from "./shared";

type Outcome = (typeof QA_RESULT_OUTCOMES)[number];

/**
 * QA view (T-084, FR-6.4, AC-22): tasks ready for testing (OQ-162) with the acceptance criteria of their
 * requirements and their pull requests, regressions (OQ-165) and every recorded result; QA records results and
 * files bugs from failed ones (OQ-163).
 */
export function QaView() {
  const { orgSlug, projectId } = useParams<{ orgSlug: string; projectId: string }>();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const outcome = search.get("result");
  const base = `/${orgSlug}/p/${projectId}`;
  const { can } = useProject(projectId);
  const canRecord = can("qa_result.write");

  const queue = useInfiniteQuery({
    queryKey: [...projectKey(projectId), "qa-queue"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.call(listQaQueueRoute, { params: { projectId }, query: { cursor: pageParam } }),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const items = queue.data?.pages.flatMap((p) => p.items) ?? [];
  const total = queue.data?.pages[0]?.total ?? 0;

  function setOutcome(value: string) {
    const next = new URLSearchParams(search.toString());
    if (value) next.set("result", value);
    else next.delete("result");
    router.replace(`${pathname}${next.size > 0 ? `?${next}` : ""}`);
  }

  return (
    <section className="grid gap-6">
      <h1 className="text-2xl">QA</h1>

      <Panel title="Ready for testing">
        {queue.isPending ? <Skeleton className="h-24" /> : null}
        {queue.isError ? <Alert variant="destructive">The QA queue could not be loaded.</Alert> : null}
        {queue.data && items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing to test: no task is in review or has a merged pull request without a passing result.
          </p>
        ) : null}
        {items.length > 0 ? (
          <ul className="grid gap-3" aria-label="Tasks ready for testing">
            {items.map((item) => (
              <QueueEntry
                key={item.task.id}
                item={item}
                base={base}
                projectId={projectId}
                canRecord={canRecord}
              />
            ))}
          </ul>
        ) : null}
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>
            {items.length} of {total}
          </span>
          {queue.hasNextPage ? (
            <Button variant="outline" size="sm" onClick={() => queue.fetchNextPage()}>
              Load more
            </Button>
          ) : null}
        </div>
      </Panel>

      <QaResults
        projectId={projectId}
        base={base}
        title="Regressions"
        filter={{ regression: "true" }}
        empty="None: no test failed after an earlier pass."
      />

      <QaResults
        projectId={projectId}
        base={base}
        title="Test results"
        filter={outcome ? { result: [outcome as Outcome] } : {}}
        empty="No test results yet."
        aside={
          <NativeSelect
            aria-label="Result"
            className="w-40"
            value={outcome ?? ""}
            onChange={(e) => setOutcome(e.target.value)}
          >
            <option value="">All results</option>
            {QA_RESULT_OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </NativeSelect>
        }
      />
    </section>
  );
}

function QueueEntry({
  item,
  base,
  projectId,
  canRecord,
}: {
  item: QaQueueItem;
  base: string;
  projectId: string;
  canRecord: boolean;
}) {
  const t = item.task;
  const last = item.latest_result;
  return (
    <li className="grid gap-2 rounded-md border p-3 text-sm" aria-label={t.title}>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`${base}/tasks/${t.id}`} className="font-medium hover:underline">
          {t.external_id ? <span className="font-mono">{t.external_id} </span> : null}
          {t.title}
        </Link>
        <StatusPill status={t.status} />
        {t.type === "bug" ? <Badge className="bg-card">bug</Badge> : null}
        {last ? (
          <Badge className={cn("border-current bg-card", outcomeTone(last.result))}>
            last: {last.result}
          </Badge>
        ) : (
          <span className="text-xs text-muted-foreground">not tested yet</span>
        )}
        {last?.regression ? (
          <Badge className="border-destructive bg-card text-destructive">regression</Badge>
        ) : null}
        {item.open_bugs > 0 ? (
          <span className="text-xs text-muted-foreground">
            {item.open_bugs} open bug{item.open_bugs === 1 ? "" : "s"}
          </span>
        ) : null}
        {canRecord ? (
          <span className="ml-auto">
            <RecordResult projectId={projectId} target={{ task: t, requirements: item.requirements }} />
          </span>
        ) : null}
      </div>
      {item.pull_requests.length > 0 ? (
        <ul className="flex flex-wrap gap-3 text-xs" aria-label="Pull requests">
          {item.pull_requests.map((pr) => (
            <li key={pr.id}>
              <a href={pr.url} target="_blank" rel="noreferrer" className="hover:underline">
                #{pr.number} {pr.title} ↗
              </a>{" "}
              <span className="text-muted-foreground">({pr.status})</span>
            </li>
          ))}
        </ul>
      ) : null}
      {item.requirements.length > 0 ? (
        <div className="grid gap-2">
          {item.requirements.map((r) => (
            <div key={r.id} className="grid gap-1">
              <Link href={`${base}/requirements/${r.id}`} className="text-xs hover:underline">
                <span className="font-mono">{r.code}</span> {r.title}
              </Link>
              <section aria-label={`Acceptance criteria of ${r.code}`}>
                <p className="text-xs text-muted-foreground">
                  Acceptance criteria, version {r.criteria_version}
                  {r.criteria_approved ? " (approved)" : " (draft: no version approved yet)"}
                </p>
                {r.acceptance_criteria ? (
                  <p className="whitespace-pre-wrap rounded-md bg-muted/50 p-2 text-xs">
                    {r.acceptance_criteria}
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">No acceptance criteria written.</p>
                )}
              </section>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          No requirement linked: no acceptance criteria to test against.
        </p>
      )}
    </li>
  );
}
