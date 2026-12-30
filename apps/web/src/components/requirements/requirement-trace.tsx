"use client";

import {
  getRequirementTraceRoute,
  linkRequirementSpecificationRoute,
  listDocumentsRoute,
  type RequirementTrace as Trace,
  type TraceState,
  type TraceStep,
  type TraceTask,
  unlinkRequirementSpecificationRoute,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { type ReactNode, useState } from "react";
import { StatusPill } from "@/components/projects/status-pill";
import { Panel } from "@/components/tasks/panel";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, Td, Th } from "@/components/ui/table";
import { api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { cn } from "@/lib/utils";
import { label, requirementKey } from "./shared";

const STEP_LABELS: Record<TraceStep, string> = {
  specification: "Design specification",
  task: "Tasks",
  code: "Branch / pull request",
  merged: "Merged",
  qa: "QA result",
  client_acceptance: "Client acceptance",
};

const STATE_LABELS: Record<TraceState, string> = {
  done: "Done",
  in_progress: "In progress",
  failed: "Failed",
  gap: "Gap",
};

const STATE_TONES: Record<TraceState, string> = {
  done: "text-status-done",
  in_progress: "text-status-in-progress",
  failed: "border-destructive text-destructive",
  gap: "border-dashed border-destructive text-destructive",
};

/** A step's state in words, with its colour; a gap also has a dashed border (never colour alone). */
function StateBadge({ state, step }: { state: TraceState; step?: TraceStep }) {
  return (
    <Badge
      className={cn("border-current bg-card", STATE_TONES[state])}
      aria-label={step ? `${STEP_LABELS[step]}: ${STATE_LABELS[state]}` : undefined}
    >
      {STATE_LABELS[state]}
    </Badge>
  );
}

const traceKey = (projectId: string, requirementId: string) =>
  [...requirementKey(projectId, requirementId), "trace"] as const;

/**
 * The traceability chain of a requirement (T-085, FR-5.10; OQ-184 – OQ-187): design specification → tasks →
 * branches / pull requests → merged → QA results → client acceptance. Every step is shown, a missing link as a gap
 * rather than left out. Document writers link and unlink specification documents.
 */
export function RequirementTraceView() {
  const { orgSlug, projectId, requirementId } = useParams<{
    orgSlug: string;
    projectId: string;
    requirementId: string;
  }>();
  const base = `/${orgSlug}/p/${projectId}`;
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const trace = useQuery<Trace>({
    queryKey: traceKey(projectId, requirementId),
    queryFn: () => api.call(getRequirementTraceRoute, { params: { requirementId } }),
  });

  async function change(call: () => Promise<Trace>) {
    setMessage(null);
    try {
      queryClient.setQueryData(traceKey(projectId, requirementId), await call());
      await queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
      return true;
    } catch (err) {
      setMessage(errorMessage(err));
      return false;
    }
  }

  if (trace.isPending) return <Skeleton className="h-64" />;
  if (trace.isError) return <Alert variant="destructive">The traceability chain could not be loaded.</Alert>;
  const t = trace.data;
  const gaps = t.steps.filter((s) => s.state === "gap").length;

  return (
    <section className="grid gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-mono text-sm text-muted-foreground">{t.requirement.code}</span>
        <h1 className="text-2xl">Traceability · {t.requirement.title}</h1>
        <Badge className="bg-card">{label(t.requirement.status)}</Badge>
        <Button asChild variant="ghost" className="ml-auto">
          <Link href={`${base}/requirements/${t.requirement.id}`}>Back to requirement</Link>
        </Button>
      </div>
      {message ? <Alert variant="destructive">{message}</Alert> : null}

      <ol aria-label="Traceability chain" className="flex flex-wrap items-stretch gap-2">
        {t.steps.map((s, i) => (
          <li key={s.step} className="flex items-center gap-2">
            <a
              href={`#step-${s.step}`}
              className={cn(
                "grid gap-1 rounded-md border bg-card px-3 py-2 text-sm hover:bg-accent",
                s.state === "gap" && "border-dashed border-destructive",
              )}
            >
              <span className="font-medium">{STEP_LABELS[s.step]}</span>
              <StateBadge state={s.state} step={s.step} />
            </a>
            {i < t.steps.length - 1 ? (
              <span aria-hidden className="text-muted-foreground">
                →
              </span>
            ) : null}
          </li>
        ))}
      </ol>
      <p className="text-sm text-muted-foreground">
        {gaps === 0 ? "No gaps in the chain." : `${gaps} ${gaps === 1 ? "gap" : "gaps"} in the chain.`}
      </p>

      <Specifications trace={t} base={base} onChange={change} />
      <Tasks trace={t} base={base} />
      <QaResults trace={t} />
      <ClientAcceptance trace={t} />
    </section>
  );
}

function StepPanel({
  step,
  trace,
  aside,
  children,
}: {
  step: TraceStep;
  trace: Trace;
  aside?: ReactNode;
  children: ReactNode;
}) {
  const state = trace.steps.find((s) => s.step === step)?.state ?? "gap";
  return (
    <div id={`step-${step}`} className="scroll-mt-4">
      <Panel
        title={STEP_LABELS[step]}
        aside={
          <span className="flex items-center gap-2">
            {aside}
            <StateBadge state={state} />
          </span>
        }
      >
        {children}
      </Panel>
    </div>
  );
}

function Gap({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-md border border-dashed border-destructive p-3 text-sm text-destructive">
      Gap: {children}
    </p>
  );
}

function Specifications({
  trace: t,
  base,
  onChange,
}: {
  trace: Trace;
  base: string;
  onChange: (call: () => Promise<Trace>) => Promise<boolean>;
}) {
  const { projectId } = useParams<{ projectId: string }>();
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState("");
  const candidates = useQuery({
    queryKey: [...projectKey(projectId), "documents", "specification-picker", q],
    enabled: adding,
    queryFn: () =>
      api.call(listDocumentsRoute, {
        params: { projectId },
        query: { type: ["specification"], q: q.trim() || undefined, limit: 20 },
      }),
  });
  const linked = new Set(t.specifications.map((s) => s.id));
  const empty = t.specifications.length === 0 && t.design_references.length === 0;

  return (
    <StepPanel
      step="specification"
      trace={t}
      aside={
        t.can_link_specification && !adding ? (
          <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
            + Link specification
          </Button>
        ) : null
      }
    >
      {adding ? (
        <div className="grid gap-2 rounded-md border p-2">
          <Input
            aria-label="Find a specification to link"
            placeholder="Search specification documents"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <ul className="grid gap-1">
            {(candidates.data?.items ?? [])
              .filter((d) => !linked.has(d.id))
              .map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    className="text-left text-sm hover:underline"
                    onClick={async () => {
                      const done = await onChange(() =>
                        api.call(linkRequirementSpecificationRoute, {
                          params: { requirementId: t.requirement.id, documentId: d.id },
                        }),
                      );
                      if (done) setAdding(false);
                    }}
                  >
                    Link: {d.title}
                  </button>
                </li>
              ))}
          </ul>
          {candidates.data?.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No specification documents match.</p>
          ) : null}
          <Button size="sm" variant="ghost" className="justify-self-start" onClick={() => setAdding(false)}>
            Cancel
          </Button>
        </div>
      ) : null}
      {empty ? (
        <Gap>no specification document or design reference is linked.</Gap>
      ) : (
        <ul className="grid gap-1 text-sm">
          {t.specifications.map((s) => (
            <li key={s.id} className="flex items-center gap-2">
              <span className="text-muted-foreground">Specification</span>
              <Link href={`${base}/docs/${s.id}`} className="hover:underline">
                {s.title}
              </Link>
              {t.can_link_specification ? (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Unlink ${s.title}`}
                  onClick={() =>
                    onChange(async () => {
                      await api.call(unlinkRequirementSpecificationRoute, {
                        params: { requirementId: t.requirement.id, documentId: s.id },
                      });
                      return api.call(getRequirementTraceRoute, {
                        params: { requirementId: t.requirement.id },
                      });
                    })
                  }
                >
                  unlink
                </Button>
              ) : null}
            </li>
          ))}
          {t.design_references.map((d) => (
            <li key={d.id} className="flex items-center gap-2">
              <span className="text-muted-foreground">Design</span>
              <a href={d.url} target="_blank" rel="noreferrer" className="hover:underline">
                {d.title}
              </a>
              <Badge className="bg-card">{label(d.approval_status)}</Badge>
            </li>
          ))}
        </ul>
      )}
    </StepPanel>
  );
}

function GitCell({ task }: { task: TraceTask }) {
  if (task.git.links.length === 0) return <StateBadge state="gap" />;
  return (
    <ul className="grid gap-0.5">
      {task.git.links.map((l) => (
        <li key={`${l.type}-${l.id}`} className="flex items-center gap-1 text-xs">
          <span className="text-muted-foreground">{l.type === "pull_request" ? "PR" : l.type}</span>
          {l.url ? (
            <a href={l.url} target="_blank" rel="noreferrer" className="font-mono hover:underline">
              {l.ref.length === 40 ? l.ref.slice(0, 7) : l.ref}
            </a>
          ) : (
            <span className="font-mono">{l.ref}</span>
          )}
          {l.status ? <span className="text-muted-foreground">{label(l.status)}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function Tasks({ trace: t, base }: { trace: Trace; base: string }) {
  const codeState = t.steps.find((s) => s.step === "code")?.state ?? "gap";
  const mergedState = t.steps.find((s) => s.step === "merged")?.state ?? "gap";
  return (
    <StepPanel step="task" trace={t}>
      {t.tasks.length === 0 ? (
        <Gap>no task is linked to this requirement.</Gap>
      ) : (
        <>
          <p id="step-code" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            {STEP_LABELS.code} <StateBadge state={codeState} step="code" />
            <span id="step-merged" className="flex items-center gap-2">
              {STEP_LABELS.merged} <StateBadge state={mergedState} step="merged" />
            </span>
          </p>
          <Table aria-label="Linked tasks and their delivery">
            <thead>
              <tr>
                <Th>Task</Th>
                <Th>Status</Th>
                <Th>Branch / pull request</Th>
                <Th>Merged</Th>
                <Th>QA</Th>
              </tr>
            </thead>
            <tbody>
              {t.tasks.map((task) => (
                <tr key={task.id} className={cn(!task.counted && "text-muted-foreground")}>
                  <Td>
                    {task.external_id ? (
                      <span className="mr-2 font-mono text-xs text-muted-foreground">{task.external_id}</span>
                    ) : null}
                    <Link href={`${base}/tasks/${task.id}`} className="hover:underline">
                      {task.title}
                    </Link>
                    {!task.counted ? <span className="ml-2 text-xs">(not counted)</span> : null}
                  </Td>
                  <Td>
                    <StatusPill status={task.status} />
                  </Td>
                  <Td>
                    <GitCell task={task} />
                  </Td>
                  <Td>
                    <span className="flex items-center gap-2">
                      <StateBadge state={task.merged} />
                      {task.git.delivery.released_in ? (
                        <span className="text-xs text-muted-foreground">
                          released in {task.git.delivery.released_in}
                        </span>
                      ) : null}
                    </span>
                  </Td>
                  <Td>
                    <StateBadge state={task.qa} />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      )}
    </StepPanel>
  );
}

function QaResults({ trace: t }: { trace: Trace }) {
  const taskTitle = new Map(t.tasks.map((task) => [task.id, task.title]));
  return (
    <StepPanel step="qa" trace={t}>
      {t.qa_results.length === 0 ? (
        <Gap>no QA result for the requirement or its tasks.</Gap>
      ) : (
        <ul className="grid gap-1 text-sm">
          {t.qa_results.map((q) => (
            <li key={q.id} className="flex flex-wrap items-center gap-2">
              <span>{q.title}</span>
              <span className="text-muted-foreground">
                {q.task_id ? (taskTitle.get(q.task_id) ?? "another task") : "the requirement"}
              </span>
              <Badge
                className={cn(
                  "bg-card",
                  q.result === "failed" && "border-destructive text-destructive",
                  q.result === "passed" && "text-status-done",
                )}
              >
                {q.result ?? label(q.test_status)}
              </Badge>
              {q.regression ? <Badge className="bg-card text-destructive">regression</Badge> : null}
              {q.tested_at ? (
                <span className="text-xs text-muted-foreground">
                  {new Date(q.tested_at).toLocaleDateString("en")}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </StepPanel>
  );
}

function ClientAcceptance({ trace: t }: { trace: Trace }) {
  const judged = t.client_approvals.filter((a) => a.version === t.judged_version);
  return (
    <StepPanel step="client_acceptance" trace={t}>
      <p className="text-sm text-muted-foreground">Judged on v{t.judged_version}.</p>
      {judged.length === 0 ? <Gap>the client has not been asked to approve v{t.judged_version}.</Gap> : null}
      {t.client_approvals.length > 0 ? (
        <ul className="grid gap-1 text-sm">
          {t.client_approvals.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2">
              <span>v{a.version ?? "?"}</span>
              <Badge className="bg-card">{label(a.status)}</Badge>
              {a.approver ? <span>by {a.approver.name}</span> : null}
              {a.decided_at ? (
                <span className="text-xs text-muted-foreground">
                  {new Date(a.decided_at).toLocaleDateString("en")}
                </span>
              ) : null}
              {a.comment ? <span className="text-muted-foreground">“{a.comment}”</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </StepPanel>
  );
}
