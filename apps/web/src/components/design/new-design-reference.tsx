"use client";

import {
  createDesignReferenceRoute,
  type DesignReferenceDetail,
  listRequirementsRoute,
  listTasksRoute,
} from "@pip/contracts";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";

/**
 * Publish a design reference (AC-21, OQ-012): a title, a link to the design (Figma or any http(s) URL) and,
 * optionally, the requirement and task it designs. `requirementId` presets the requirement.
 */
export function NewDesignReference({
  projectId,
  requirementId,
  trigger = "New design reference",
  onCreated,
}: {
  projectId: string;
  requirementId?: string;
  trigger?: string;
  onCreated: (r: DesignReferenceDetail) => void;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [requirement, setRequirement] = useState(requirementId ?? "");
  const [task, setTask] = useState("");
  const [error, setError] = useState<string | null>(null);

  const requirements = useQuery({
    queryKey: [...projectKey(projectId), "requirements", "picker"],
    enabled: open && !requirementId,
    queryFn: () => api.call(listRequirementsRoute, { params: { projectId }, query: { limit: 100 } }),
  });
  const tasks = useQuery({
    queryKey: [...projectKey(projectId), "tasks", "picker", "design"],
    enabled: open,
    queryFn: () => api.call(listTasksRoute, { params: { projectId }, query: { limit: 100 } }),
  });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      const created = await api.call(createDesignReferenceRoute, {
        params: { projectId },
        body: { title, url, requirement_id: requirement || null, task_id: task || null },
      });
      setOpen(false);
      setTitle("");
      setUrl("");
      setTask("");
      onCreated(created);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>{trigger}</Button>
      </DialogTrigger>
      <DialogContent
        title="New design reference"
        description="A link to the design. Ask for a review once it is ready."
      >
        <form onSubmit={submit} className="grid gap-3">
          {error ? <Alert variant="destructive">{error}</Alert> : null}
          <label htmlFor="design-title" className="text-sm font-medium">
            Title
          </label>
          <Input id="design-title" required value={title} onChange={(e) => setTitle(e.target.value)} />
          <label htmlFor="design-url" className="text-sm font-medium">
            Link
          </label>
          <Input
            id="design-url"
            type="url"
            required
            placeholder="https://www.figma.com/file/…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          {requirementId ? null : (
            <>
              <label htmlFor="design-requirement" className="text-sm font-medium">
                Requirement <span className="font-normal text-muted-foreground">(optional)</span>
              </label>
              <NativeSelect
                id="design-requirement"
                value={requirement}
                onChange={(e) => setRequirement(e.target.value)}
              >
                <option value="">None</option>
                {(requirements.data?.items ?? []).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code} · {r.title}
                  </option>
                ))}
              </NativeSelect>
            </>
          )}
          <label htmlFor="design-task" className="text-sm font-medium">
            Task <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <NativeSelect id="design-task" value={task} onChange={(e) => setTask(e.target.value)}>
            <option value="">None</option>
            {(tasks.data?.items ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.external_id ? `${t.external_id} · ` : ""}
                {t.title}
              </option>
            ))}
          </NativeSelect>
          <Button type="submit" className="justify-self-end">
            Publish
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
