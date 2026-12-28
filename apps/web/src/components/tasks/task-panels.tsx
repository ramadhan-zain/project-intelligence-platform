"use client";

import {
  addTaskDependencyRoute,
  addTaskLinkRoute,
  type GitLinkType,
  listConflictsRoute,
  listImplementationSummariesRoute,
  listTaskLinksRoute,
  listTaskRequirementsRoute,
  listTasksRoute,
  removeTaskDependencyRoute,
  removeTaskLinkRoute,
  resolveConflictRoute,
  type TaskDetail,
  type TaskLink,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import { StatusPill } from "@/components/projects/status-pill";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, Td, Th } from "@/components/ui/table";
import { api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { Panel } from "./panel";
import { label, taskKey } from "./shared";
import { useProjectChoices } from "./use-project-data";

const GIT_TYPES: GitLinkType[] = ["pull_request", "commit", "branch"];

/** Tasks this one is blocked by and blocks (FR-5.4, OQ-091); writers add or remove what blocks it. */
export function DependenciesPanel({
  task,
  projectId,
  base,
  canWrite,
}: {
  task: TaskDetail;
  projectId: string;
  base: string;
  canWrite: boolean;
}) {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const candidates = useQuery({
    queryKey: [...projectKey(projectId), "tasks", "picker", q],
    enabled: adding,
    queryFn: () =>
      api.call(listTasksRoute, { params: { projectId }, query: { q: q.trim() || undefined, limit: 20 } }),
  });
  const taken = new Set([task.id, ...task.dependencies.blocked_by.map((d) => d.id)]);

  async function change(call: () => Promise<TaskDetail>) {
    setError(null);
    try {
      queryClient.setQueryData(taskKey(projectId, task.id), await call());
      await queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const list = (items: TaskLink[], removable: boolean) =>
    items.length === 0 ? (
      <p className="text-sm text-muted-foreground">None.</p>
    ) : (
      <ul className="grid gap-1">
        {items.map((d) => (
          <li key={d.id} className="flex items-center gap-2 text-sm">
            {d.external_id ? (
              <span className="font-mono text-xs text-muted-foreground">{d.external_id}</span>
            ) : null}
            <Link href={`${base}/tasks/${d.id}`} className="hover:underline">
              {d.title}
            </Link>
            <StatusPill status={d.status} />
            {removable && canWrite ? (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Remove dependency on ${d.title}`}
                onClick={() =>
                  change(() =>
                    api.call(removeTaskDependencyRoute, {
                      params: { taskId: task.id, blockingTaskId: d.id },
                    }),
                  )
                }
              >
                remove
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    );

  return (
    <Panel
      title="Dependencies"
      aside={
        canWrite && !adding ? (
          <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
            + Add dependency
          </Button>
        ) : null
      }
    >
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {adding ? (
        <div className="grid gap-2 rounded-md border p-2">
          <Input
            aria-label="Find a blocking task"
            placeholder="Search title or ID"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <ul className="grid gap-1">
            {(candidates.data?.items ?? [])
              .filter((c) => !taken.has(c.id))
              .map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className="text-left text-sm hover:underline"
                    onClick={async () => {
                      await change(() =>
                        api.call(addTaskDependencyRoute, {
                          params: { taskId: task.id },
                          body: { blocking_task_id: c.id },
                        }),
                      );
                      setAdding(false);
                    }}
                  >
                    Blocked by: {c.external_id ? `${c.external_id} · ` : ""}
                    {c.title}
                  </button>
                </li>
              ))}
          </ul>
          <Button size="sm" variant="ghost" className="justify-self-start" onClick={() => setAdding(false)}>
            Cancel
          </Button>
        </div>
      ) : null}
      <h3 className="text-sm text-muted-foreground">Blocked by</h3>
      {list(task.dependencies.blocked_by, true)}
      <h3 className="text-sm text-muted-foreground">Blocks</h3>
      {list(task.dependencies.blocking, false)}
    </Panel>
  );
}

/** Linked pull requests, commits and branches with how each was linked (FR-4.6, FR-4.7, OQ-048, OQ-101). */
export function GitPanel({
  task,
  projectId,
  canWrite,
}: {
  task: TaskDetail;
  projectId: string;
  canWrite: boolean;
}) {
  const queryClient = useQueryClient();
  const { repositories } = useProjectChoices(projectId);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ type: "pull_request" as GitLinkType, repository: "", ref: "" });
  const links = useQuery({
    queryKey: [...taskKey(projectId, task.id), "links"],
    queryFn: () => api.call(listTaskLinksRoute, { params: { taskId: task.id } }),
  });

  async function change(call: () => Promise<unknown>) {
    setError(null);
    try {
      await call();
      await queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
    } catch (err) {
      setError(errorMessage(err));
    }
  }
  async function link(event: FormEvent) {
    event.preventDefault();
    const repository = form.repository || repositories[0]?.id;
    if (!repository) return;
    await change(() =>
      api.call(addTaskLinkRoute, {
        params: { taskId: task.id },
        body: { type: form.type, repository_id: repository, ref: form.ref },
      }),
    );
    setForm((f) => ({ ...f, ref: "" }));
  }

  if (repositories.length === 0 && (links.data?.links.length ?? 0) === 0) {
    return (
      <Panel title="Git activity">
        <p className="text-sm text-muted-foreground">
          No Git integration on this project yet — links appear when a repository is connected.
        </p>
      </Panel>
    );
  }
  return (
    <Panel title="Git activity">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {links.isPending ? <Skeleton className="h-12" /> : null}
      {links.data ? (
        <>
          <p className="text-xs text-muted-foreground">
            Delivery: {label(links.data.delivery.stage)}
            {links.data.delivery.released_in ? ` · released in ${links.data.delivery.released_in}` : ""}
          </p>
          {links.data.links.length === 0 ? (
            <p className="text-sm text-muted-foreground">No linked pull requests, commits or branches.</p>
          ) : (
            <Table aria-label="Git links">
              <thead>
                <tr>
                  <Th>Type</Th>
                  <Th>Ref</Th>
                  <Th>Title</Th>
                  <Th>Status</Th>
                  <Th>Linked</Th>
                  {canWrite ? <Th /> : null}
                </tr>
              </thead>
              <tbody>
                {links.data.links.map((l) => (
                  <tr key={`${l.type}-${l.id}`}>
                    <Td>{label(l.type)}</Td>
                    <Td className="font-mono text-xs">
                      {l.url ? (
                        <a href={l.url} target="_blank" rel="noreferrer" className="hover:underline">
                          {l.ref}
                        </a>
                      ) : (
                        l.ref
                      )}
                    </Td>
                    <Td>{l.title}</Td>
                    <Td>{l.status ?? "—"}</Td>
                    <Td>{l.source === "manual" ? "manual" : `by ${l.source}`}</Td>
                    {canWrite ? (
                      <Td>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Unlink ${l.ref}`}
                          onClick={() =>
                            change(() =>
                              api.call(removeTaskLinkRoute, {
                                params: { taskId: task.id, type: l.type, itemId: l.id },
                              }),
                            )
                          }
                        >
                          unlink
                        </Button>
                      </Td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </>
      ) : null}
      {canWrite && repositories.length > 0 ? (
        <form onSubmit={link} className="flex flex-wrap items-center gap-2" aria-label="Link Git activity">
          <NativeSelect
            aria-label="Link type"
            value={form.type}
            onChange={(e) => setForm((f) => ({ ...f, type: e.target.value as GitLinkType }))}
          >
            {GIT_TYPES.map((t) => (
              <option key={t} value={t}>
                {label(t)}
              </option>
            ))}
          </NativeSelect>
          {repositories.length > 1 ? (
            <NativeSelect
              aria-label="Link repository"
              value={form.repository}
              onChange={(e) => setForm((f) => ({ ...f, repository: e.target.value }))}
            >
              {repositories.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </NativeSelect>
          ) : null}
          <Input
            aria-label="Reference"
            placeholder={
              form.type === "pull_request" ? "PR number" : form.type === "commit" ? "Full sha" : "Branch"
            }
            className="w-48"
            required
            value={form.ref}
            onChange={(e) => setForm((f) => ({ ...f, ref: e.target.value }))}
          />
          <Button type="submit" size="sm" variant="outline">
            Link
          </Button>
        </form>
      ) : null}
    </Panel>
  );
}

/** What agents and developers say they implemented (T-065, FR-8.7); an agent's is marked agent-generated. */
export function SummariesPanel({ task, projectId }: { task: TaskDetail; projectId: string }) {
  const summaries = useQuery({
    queryKey: [...taskKey(projectId, task.id), "summaries"],
    queryFn: () => api.call(listImplementationSummariesRoute, { params: { taskId: task.id } }),
  });
  const items = summaries.data?.items ?? [];
  if (summaries.isPending || items.length === 0) return null;
  return (
    <Panel title="Implementation summaries">
      <ul className="grid gap-2">
        {items.map((s) => (
          <li key={s.id} className="grid gap-1 rounded-md border p-2 text-sm">
            <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {s.agent_generated ? (
                <Badge className="border-[color:var(--prov-agent)] bg-[color:var(--prov-agent)] text-white">
                  Agent
                </Badge>
              ) : null}
              {new Date(s.created_at).toLocaleString("en")}
              {s.pull_request ? (
                s.pull_request.url ? (
                  <a href={s.pull_request.url} target="_blank" rel="noreferrer" className="hover:underline">
                    PR #{s.pull_request.number}
                  </a>
                ) : (
                  <span>PR #{s.pull_request.number}</span>
                )
              ) : null}
              {s.commits.map((c) => (
                <span key={c.sha} className="font-mono">
                  {c.sha.slice(0, 7)}
                </span>
              ))}
            </span>
            <p className="whitespace-pre-wrap">{s.summary}</p>
            {s.changed_files.length > 0 ? (
              <details className="text-xs text-muted-foreground">
                <summary>{s.changed_files.length} changed files</summary>
                <ul className="font-mono">
                  {s.changed_files.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              </details>
            ) : null}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** Requirements linked to this task (T-080, FR-5.11, AC-12); links are made and removed on the requirement. */
export function RequirementsPanel({
  task,
  projectId,
  base,
}: {
  task: TaskDetail;
  projectId: string;
  base: string;
}) {
  const linked = useQuery({
    queryKey: [...taskKey(projectId, task.id), "requirements"],
    queryFn: () => api.call(listTaskRequirementsRoute, { params: { taskId: task.id } }),
  });
  return (
    <Panel
      title="Requirements"
      aside={
        <Link href={`${base}/requirements`} className="text-xs text-muted-foreground hover:underline">
          All requirements
        </Link>
      }
    >
      {linked.isPending ? <Skeleton className="h-8" /> : null}
      {linked.isError ? <Alert variant="destructive">Requirements could not be loaded.</Alert> : null}
      {linked.data && linked.data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No requirement linked.</p>
      ) : null}
      <ul className="grid gap-1">
        {linked.data?.items.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-mono text-xs text-muted-foreground">{r.code}</span>
            <Link href={`${base}/requirements/${r.id}`} className="hover:underline">
              {r.title}
            </Link>
            <Badge className="bg-card">{label(r.status)}</Badge>
            <span className="text-xs text-muted-foreground">
              v{r.version} {label(r.approval_status)}
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** Open sync conflicts of this task, for managers (T-121, BR-006): what the source sent and was not applied. */
export function ConflictsPanel({ task, projectId }: { task: TaskDetail; projectId: string }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const conflicts = useQuery({
    queryKey: [...projectKey(projectId), "conflicts"],
    queryFn: () => api.call(listConflictsRoute, { params: { projectId }, query: { limit: 100 } }),
  });
  const mine = (conflicts.data?.items ?? []).filter((c) => c.entity.id === task.id);
  if (mine.length === 0) return null;
  return (
    <Panel title="Sync conflicts">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <ul className="grid gap-1">
        {mine.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
            <span className="font-medium">{label(c.field)}</span>
            <span className="text-muted-foreground">
              {label(c.reason)}: kept {JSON.stringify(c.current)}, not applied {JSON.stringify(c.incoming)}
            </span>
            <Button
              size="sm"
              variant="outline"
              className="ml-auto"
              onClick={async () => {
                setError(null);
                try {
                  await api.call(resolveConflictRoute, { params: { projectId, conflictId: c.id } });
                  await queryClient.invalidateQueries({ queryKey: [...projectKey(projectId), "conflicts"] });
                } catch (err) {
                  setError(errorMessage(err));
                }
              }}
            >
              Mark resolved
            </Button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
