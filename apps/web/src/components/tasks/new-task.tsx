"use client";

import {
  type CanonicalTaskStatus,
  createTaskRoute,
  type TaskDetail,
  type TaskPriority,
} from "@pip/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { label, PRIORITIES, STATUSES } from "./shared";
import { useProjectChoices } from "./use-project-data";

/** S-08 *New task*: a platform-native task (OQ-095) with title, status, priority, assignee, labels, milestone, dates. */
export function NewTask({
  projectId,
  onCreated,
}: {
  projectId: string;
  onCreated?: (task: TaskDetail) => void;
}) {
  const queryClient = useQueryClient();
  const { people, milestones } = useProjectChoices(projectId);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    title: "",
    status: "backlog" as CanonicalTaskStatus,
    priority: "" as TaskPriority | "",
    assignee: "",
    labels: "",
    milestone: "",
    start: "",
    due: "",
  });
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [name]: e.target.value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      const task = await api.call(createTaskRoute, {
        params: { projectId },
        body: {
          title: form.title,
          status: form.status,
          priority: form.priority || null,
          assignee_id: form.assignee || null,
          labels: form.labels
            .split(",")
            .map((l) => l.trim())
            .filter(Boolean),
          milestone_id: form.milestone || null,
          start_date: form.start || null,
          due_date: form.due || null,
        },
      });
      await queryClient.invalidateQueries({ queryKey: [...projectKey(projectId), "tasks"] });
      setOpen(false);
      setForm((f) => ({ ...f, title: "", labels: "" }));
      onCreated?.(task);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>New task</Button>
      </DialogTrigger>
      <DialogContent
        title="New task"
        description="A task on the platform; synchronized tasks come from repositories."
      >
        <form onSubmit={submit} className="grid gap-3">
          {error ? <Alert variant="destructive">{error}</Alert> : null}
          <Field id="new-task-title" label="Title">
            <Input id="new-task-title" required value={form.title} onChange={set("title")} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field id="new-task-status" label="Status">
              <NativeSelect id="new-task-status" value={form.status} onChange={set("status")}>
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {label(s)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field id="new-task-priority" label="Priority">
              <NativeSelect id="new-task-priority" value={form.priority} onChange={set("priority")}>
                <option value="">None</option>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field id="new-task-assignee" label="Assignee">
              <NativeSelect id="new-task-assignee" value={form.assignee} onChange={set("assignee")}>
                <option value="">Unassigned</option>
                {people.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field id="new-task-milestone" label="Milestone">
              <NativeSelect id="new-task-milestone" value={form.milestone} onChange={set("milestone")}>
                <option value="">None</option>
                {milestones.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field id="new-task-start" label="Start date">
              <Input id="new-task-start" type="date" value={form.start} onChange={set("start")} />
            </Field>
            <Field id="new-task-due" label="Due date">
              <Input id="new-task-due" type="date" value={form.due} onChange={set("due")} />
            </Field>
          </div>
          <Field id="new-task-labels" label="Labels (comma-separated)">
            <Input id="new-task-labels" value={form.labels} onChange={set("labels")} />
          </Field>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit">Create</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Field({ id, label: text, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {text}
      </label>
      {children}
    </div>
  );
}
