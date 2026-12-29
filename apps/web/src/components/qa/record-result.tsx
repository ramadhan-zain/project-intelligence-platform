"use client";

import {
  createQaResultRoute,
  listRequirementsRoute,
  QA_RESULT_OUTCOMES,
  type QaOutcome,
  type QaResult,
  type QaTestStatus,
  updateQaResultRoute,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";

type Target =
  | {
      /** Record a new result for this task, against one of `requirements` or none. */
      task: { id: string; title: string };
      requirements: { id: string; code: string; title: string }[];
    }
  | {
      /** Record a new result for this requirement. */
      requirement: { id: string; code: string; title: string };
    }
  /** Complete a planned or in-progress result. */
  | { result: QaResult };

/**
 * Record a test result (AC-22, FR-2.8) against a task and/or requirement, or complete one that was planned. A
 * completed result is final: testing again records a new one (OQ-163).
 */
export function RecordResult({
  projectId,
  target,
  trigger = "Record result",
}: {
  projectId: string;
  target: Target;
  trigger?: string;
}) {
  const queryClient = useQueryClient();
  const completing = "result" in target ? target.result : null;
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(completing?.title ?? "");
  const [requirement, setRequirement] = useState("");
  const [status, setStatus] = useState<QaTestStatus>("completed");
  const [outcome, setOutcome] = useState<QaOutcome>("passed");
  const [notes, setNotes] = useState(completing?.notes ?? "");
  const [error, setError] = useState<string | null>(null);

  // A task's linked requirements are given; a task-less result needs none; a lone requirement is preset.
  const fixedRequirement = "requirement" in target ? target.requirement : null;
  const choices = "task" in target ? target.requirements : null;
  const allRequirements = useQuery({
    queryKey: [...projectKey(projectId), "requirements", "picker"],
    enabled: open && choices !== null && choices.length === 0,
    queryFn: () => api.call(listRequirementsRoute, { params: { projectId }, query: { limit: 100 } }),
  });
  const options = choices && choices.length > 0 ? choices : (allRequirements.data?.items ?? []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const done = status === "completed";
    try {
      if (completing) {
        await api.call(
          updateQaResultRoute,
          {
            params: { qaResultId: completing.id },
            body: { title, notes, test_status: status, result: done ? outcome : null },
          },
          { ifMatch: completing.version },
        );
      } else {
        await api.call(createQaResultRoute, {
          params: { projectId },
          body: {
            title,
            task_id: "task" in target ? target.task.id : null,
            requirement_id: fixedRequirement?.id ?? (requirement || null),
            test_status: status,
            result: done ? outcome : null,
            notes,
          },
        });
        setTitle("");
        setNotes("");
      }
      setOpen(false);
      await queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const heading = completing
    ? `Complete ${completing.title}`
    : "task" in target
      ? `Test ${target.task.title}`
      : `Test ${fixedRequirement?.code ?? ""}`;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant={completing ? "outline" : "default"}>
          {trigger}
        </Button>
      </DialogTrigger>
      <DialogContent
        title={heading}
        description="What was tested and how it went. A completed result is final."
      >
        <form onSubmit={submit} className="grid gap-3">
          {error ? <Alert variant="destructive">{error}</Alert> : null}
          <label htmlFor="qa-title" className="text-sm font-medium">
            What was tested
          </label>
          <Input
            id="qa-title"
            required
            placeholder="e.g. Pay with an expired card"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          {completing || fixedRequirement ? null : (
            <>
              <label htmlFor="qa-requirement" className="text-sm font-medium">
                Requirement <span className="font-normal text-muted-foreground">(optional)</span>
              </label>
              <NativeSelect
                id="qa-requirement"
                value={requirement}
                onChange={(e) => setRequirement(e.target.value)}
              >
                <option value="">None</option>
                {options.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code} · {r.title}
                  </option>
                ))}
              </NativeSelect>
            </>
          )}
          <label htmlFor="qa-status" className="text-sm font-medium">
            Test status
          </label>
          <NativeSelect
            id="qa-status"
            value={status}
            onChange={(e) => setStatus(e.target.value as QaTestStatus)}
          >
            <option value="completed">completed</option>
            <option value="in_progress">in progress</option>
            <option value="planned">planned</option>
          </NativeSelect>
          {status === "completed" ? (
            <>
              <label htmlFor="qa-outcome" className="text-sm font-medium">
                Result
              </label>
              <NativeSelect
                id="qa-outcome"
                value={outcome}
                onChange={(e) => setOutcome(e.target.value as QaOutcome)}
              >
                {QA_RESULT_OUTCOMES.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </NativeSelect>
            </>
          ) : null}
          <label htmlFor="qa-notes" className="text-sm font-medium">
            Notes <span className="font-normal text-muted-foreground">(optional, Markdown)</span>
          </label>
          <textarea
            id="qa-notes"
            className="min-h-20 rounded-md border bg-card p-2 text-sm"
            placeholder="Steps, what you expected, what happened"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
          <Button type="submit" className="justify-self-end">
            {completing ? "Save" : "Record"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
