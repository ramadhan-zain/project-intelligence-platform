"use client";

import {
  acceptTaskRoute,
  getTaskRoute,
  type TaskDetail,
  type TaskEditableField,
  type UpdateTaskBody,
  updateTaskRoute,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { type ReactNode, useState } from "react";
import { Markdown } from "@/components/documents/markdown";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorCode, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { AgentBadge, BlockedMarker, SourceBadge, TaskStatus } from "./markers";
import { LockNote, Panel } from "./panel";
import { formatDate, isSourceTask, label, PRIORITIES, STATUSES, TYPES, taskKey } from "./shared";
import { TaskActivity } from "./task-activity";
import { ConflictsPanel, DependenciesPanel, GitPanel, SummariesPanel } from "./task-panels";
import { useProject, useProjectChoices } from "./use-project-data";

type Problem = { kind: "conflict" | "error"; text: string } | null;

/**
 * S-09 task detail (FR-5.1 – FR-5.5, FR-2.14, FR-4.7, AC-20): every field with its owner, provenance, dependencies
 * and blocked state, Git activity with manual linking, implementation summaries, comments and history. A field the
 * source owns is read-only with the reason (FR-8.3); a stale edit (409) offers a reload. Needs no Git access.
 */
export function TaskDetailView() {
  const { orgSlug, projectId, taskId } = useParams<{ orgSlug: string; projectId: string; taskId: string }>();
  const queryClient = useQueryClient();
  const { can } = useProject(projectId);
  const [problem, setProblem] = useState<Problem>(null);
  const task = useQuery<TaskDetail>({
    queryKey: taskKey(projectId, taskId),
    queryFn: () => api.call(getTaskRoute, { params: { taskId } }),
    retry: (count, err) => errorCode(err) !== "not_found" && count < 2,
  });
  const base = `/${orgSlug}/p/${projectId}`;

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
  }

  async function save(patch: UpdateTaskBody) {
    const current = task.data;
    if (!current) return;
    setProblem(null);
    try {
      const updated = await api.call(
        updateTaskRoute,
        { params: { taskId }, body: patch },
        { ifMatch: current.version },
      );
      queryClient.setQueryData(taskKey(projectId, taskId), updated);
      await refresh();
    } catch (err) {
      const code = errorCode(err);
      setProblem(
        code === "version_conflict"
          ? { kind: "conflict", text: "This task changed while you edited it." }
          : { kind: "error", text: errorMessage(err) },
      );
    }
  }

  async function accept() {
    try {
      queryClient.setQueryData(
        taskKey(projectId, taskId),
        await api.call(acceptTaskRoute, { params: { taskId } }),
      );
      await refresh();
    } catch (err) {
      setProblem({ kind: "error", text: errorMessage(err) });
    }
  }

  if (task.isPending) {
    return (
      <div className="grid gap-3">
        <Skeleton className="h-8 w-96" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  if (task.isError) {
    if (errorCode(task.error) === "not_found") {
      return (
        <section className="grid gap-2">
          <h1 className="text-2xl">Task not found</h1>
          <p className="text-sm text-muted-foreground">It does not exist, or you cannot see it.</p>
          <Link href={`${base}/board`} className="text-sm text-primary hover:underline">
            Back to the board
          </Link>
        </section>
      );
    }
    return (
      <Alert variant="destructive" className="flex items-center justify-between">
        <span>The task could not be loaded ({errorCode(task.error) ?? "network"}).</span>
        <Button size="sm" variant="outline" onClick={() => task.refetch()}>
          Retry
        </Button>
      </Alert>
    );
  }

  const t = task.data;
  const canWrite = can("task.write");
  const editable = (field: TaskEditableField) => t.editable_fields.includes(field);

  return (
    <section className="grid gap-4">
      <nav className="text-sm">
        <Link href={`${base}/board`} className="text-muted-foreground hover:text-foreground">
          ← Board
        </Link>
      </nav>
      <header className="grid gap-2">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {t.external_id ? <span className="font-mono text-muted-foreground">{t.external_id}</span> : null}
          <SourceBadge task={t} />
          <AgentBadge agent={t.agent} />
          {t.agent && !t.agent.accepted_at && canWrite ? (
            <Button size="sm" variant="outline" onClick={accept}>
              Accept
            </Button>
          ) : null}
          <BlockedMarker task={t} />
          <span className="ml-auto flex gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void navigator.clipboard?.writeText(window.location.href)}
            >
              Copy link
            </Button>
            {t.source.url ? (
              <a
                href={t.source.url}
                target="_blank"
                rel="noreferrer"
                className="text-sm text-primary hover:underline"
              >
                Open at source ↗
              </a>
            ) : null}
          </span>
        </div>
        <EditableTitle task={t} onSave={(title) => save({ title })} />
        {t.agent && !t.agent.accepted_at ? (
          <p className="text-xs text-muted-foreground">
            Changed by an agent and not yet accepted: shown as agent-generated until a person accepts it.
          </p>
        ) : null}
      </header>

      {problem ? (
        <Alert variant="destructive" className="flex items-center justify-between">
          <span>{problem.text}</span>
          {problem.kind === "conflict" ? (
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                setProblem(null);
                await task.refetch();
              }}
            >
              Reload
            </Button>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setProblem(null)}>
              Dismiss
            </Button>
          )}
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="grid content-start gap-6">
          <Description
            task={t}
            editable={editable("description")}
            onSave={(description) => save({ description })}
          />
          <DependenciesPanel task={t} projectId={projectId} base={base} canWrite={canWrite} />
          <GitPanel task={t} projectId={projectId} canWrite={canWrite} />
          <SummariesPanel task={t} projectId={projectId} />
          {can("project.manage") ? <ConflictsPanel task={t} projectId={projectId} /> : null}
          <TaskActivity
            task={t}
            projectId={projectId}
            canComment={can("comment.write")}
            canAccept={canWrite}
          />
        </div>
        <aside className="grid content-start gap-4">
          <FieldsPanel task={t} projectId={projectId} onSave={save} />
          {isSourceTask(t) ? (
            <Provenance task={t} />
          ) : (
            <p className="text-sm text-muted-foreground">Platform task</p>
          )}
        </aside>
      </div>
    </section>
  );
}

function EditableTitle({ task, onSave }: { task: TaskDetail; onSave: (title: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(task.title);
  if (!task.editable_fields.includes("title")) {
    return (
      <h1 className="text-2xl" title={task.lock_reason.title}>
        {task.title}
      </h1>
    );
  }
  if (!editing) {
    return (
      <h1 className="text-2xl">
        <button
          type="button"
          className="text-left hover:underline"
          onClick={() => {
            setValue(task.title);
            setEditing(true);
          }}
        >
          {task.title}
        </button>
      </h1>
    );
  }
  return (
    <form
      className="flex gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        await onSave(value);
        setEditing(false);
      }}
    >
      <Input aria-label="Title" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
      <Button type="submit" size="sm">
        Save
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
        Cancel
      </Button>
    </form>
  );
}

function Description({
  task,
  editable,
  onSave,
}: {
  task: TaskDetail;
  editable: boolean;
  onSave: (description: string | null) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(task.description ?? "");
  return (
    <Panel
      title="Description"
      aside={
        !editable ? (
          <LockNote reason={task.lock_reason.description} />
        ) : editing ? null : (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setValue(task.description ?? "");
              setEditing(true);
            }}
          >
            Edit
          </Button>
        )
      }
    >
      {editing ? (
        <form
          className="grid gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            await onSave(value.trim() ? value : null);
            setEditing(false);
          }}
        >
          <textarea
            aria-label="Description"
            className="min-h-32 rounded-md border bg-card p-2 font-mono text-sm"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <div className="flex gap-2">
            <Button type="submit" size="sm">
              Save
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : task.description ? (
        <Markdown source={task.description} />
      ) : (
        <p className="text-sm text-muted-foreground">No description.</p>
      )}
    </Panel>
  );
}

/** The right-hand field list: each field editable in place when the caller may, else locked with the reason. */
function FieldsPanel({
  task,
  projectId,
  onSave,
}: {
  task: TaskDetail;
  projectId: string;
  onSave: (patch: UpdateTaskBody) => Promise<void>;
}) {
  const { people, milestones } = useProjectChoices(projectId);
  const editable = (f: TaskEditableField) => task.editable_fields.includes(f);
  const row = (f: TaskEditableField, name: string, view: ReactNode, edit: ReactNode) => (
    <div className="grid grid-cols-[6rem_1fr] items-center gap-2 text-sm" data-field={f}>
      <span className="text-muted-foreground">{name}</span>
      {editable(f) ? (
        edit
      ) : (
        <span className="flex flex-wrap items-center gap-1.5" title={task.lock_reason[f]}>
          {task.field_ownership[f] === "source" || task.lock_reason[f] ? (
            <span role="img" aria-label={`Locked: ${task.lock_reason[f] ?? "read only"}`}>
              🔒
            </span>
          ) : null}
          {view}
        </span>
      )}
    </div>
  );
  return (
    <section className="grid gap-2 rounded-md border bg-card p-3" aria-label="Fields">
      {row(
        "status",
        "Status",
        <TaskStatus task={task} />,
        <span className="grid gap-1">
          <NativeSelect
            aria-label="Status"
            value={task.status}
            onChange={(e) => onSave({ status: e.target.value as TaskDetail["status"] })}
          >
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {label(s)}
              </option>
            ))}
          </NativeSelect>
          {task.original_status ? (
            <span className="text-xs text-muted-foreground">orig: "{task.original_status}"</span>
          ) : null}
        </span>,
      )}
      {row(
        "priority",
        "Priority",
        task.priority ?? "—",
        <NativeSelect
          aria-label="Priority"
          value={task.priority ?? ""}
          onChange={(e) => onSave({ priority: (e.target.value || null) as TaskDetail["priority"] })}
        >
          <option value="">None</option>
          {PRIORITIES.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </NativeSelect>,
      )}
      {row(
        "assignee_id",
        "Assignee",
        task.assignee?.name ?? "Unassigned",
        <NativeSelect
          aria-label="Assignee"
          value={task.assignee?.id ?? ""}
          onChange={(e) => onSave({ assignee_id: e.target.value || null })}
        >
          <option value="">Unassigned</option>
          {task.assignee && !people.some((m) => m.id === task.assignee?.id) ? (
            <option value={task.assignee.id}>{task.assignee.name}</option>
          ) : null}
          {people.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </NativeSelect>,
      )}
      {row(
        "labels",
        "Labels",
        task.labels.join(", ") || "—",
        <LabelsInput labels={task.labels} onSave={(labels) => onSave({ labels })} />,
      )}
      {row(
        "milestone_id",
        "Milestone",
        task.milestone?.name ?? "—",
        <NativeSelect
          aria-label="Milestone"
          value={task.milestone?.id ?? ""}
          onChange={(e) => onSave({ milestone_id: e.target.value || null })}
        >
          <option value="">None</option>
          {milestones.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </NativeSelect>,
      )}
      {row(
        "start_date",
        "Start",
        formatDate(task.start_date),
        <Input
          aria-label="Start date"
          type="date"
          value={task.start_date ?? ""}
          onChange={(e) => onSave({ start_date: e.target.value || null })}
        />,
      )}
      {row(
        "due_date",
        "Due",
        formatDate(task.due_date),
        <Input
          aria-label="Due date"
          type="date"
          value={task.due_date ?? ""}
          onChange={(e) => onSave({ due_date: e.target.value || null })}
        />,
      )}
      {row(
        "type",
        "Type",
        task.type,
        <NativeSelect
          aria-label="Type"
          value={task.type}
          onChange={(e) => onSave({ type: e.target.value as TaskDetail["type"] })}
        >
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </NativeSelect>,
      )}
      <p className="text-xs text-muted-foreground">v{task.version}</p>
    </section>
  );
}

function LabelsInput({ labels, onSave }: { labels: string[]; onSave: (labels: string[]) => Promise<void> }) {
  const [value, setValue] = useState(labels.join(", "));
  return (
    <Input
      aria-label="Labels"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => {
        const next = value
          .split(",")
          .map((l) => l.trim())
          .filter(Boolean);
        if (next.join(",") !== labels.join(",")) void onSave(next);
      }}
    />
  );
}

function Provenance({ task }: { task: TaskDetail }) {
  const s = task.source;
  const rows: [string, ReactNode][] = [
    ["Source", `${label(s.type)}${s.repository ? ` · ${s.repository.name}` : ""}`],
    ["Path", s.path ?? "—"],
    ["External id", task.external_id ?? "—"],
    ["Version", s.version ?? "—"],
    ["Source updated", s.updated_at ? new Date(s.updated_at).toLocaleString("en") : "—"],
  ];
  return (
    <section className="grid gap-1 rounded-md border p-3 text-sm" aria-label="Provenance">
      <h2 className="font-medium">Provenance</h2>
      {rows.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[6rem_1fr] gap-2">
          <span className="text-muted-foreground">{k}</span>
          <span className="break-all">{v}</span>
        </div>
      ))}
    </section>
  );
}
