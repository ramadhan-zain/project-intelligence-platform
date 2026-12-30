"use client";

import {
  type RequirementDetail as Detail,
  decideRequirementVersionRoute,
  getRequirementRoute,
  linkRequirementTaskRoute,
  listTasksRoute,
  REQUIREMENT_SET_STATUSES,
  requestApprovalRoute,
  TASK_PRIORITIES,
  unlinkRequirementTaskRoute,
  updateRequirementRoute,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { RequirementChangeRequests } from "@/components/change-requests/requirement-change-requests";
import { RequirementDesigns } from "@/components/design/requirement-designs";
import { StatusPill } from "@/components/projects/status-pill";
import { RequirementQa } from "@/components/qa/requirement-qa";
import { Panel } from "@/components/tasks/panel";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiClientError, api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { approvalLabel, label, requirementKey } from "./shared";

export function useRequirement(projectId: string, requirementId: string) {
  return useQuery<Detail>({
    queryKey: requirementKey(projectId, requirementId),
    queryFn: () => api.call(getRequirementRoute, { params: { requirementId } }),
  });
}

/**
 * One requirement (T-080): its latest version, approval, status and linked tasks. Managers edit it until a version
 * is approved (each edit the next version, a draft, AC-11), then change it only through a change request (T-081,
 * BR-011); they approve or reject the latest version, ask for an approval of it (internal or of the client), and
 * set it implemented, verified or obsolete; task writers link tasks (AC-12).
 */
export function RequirementDetailView() {
  const { orgSlug, projectId, requirementId } = useParams<{
    orgSlug: string;
    projectId: string;
    requirementId: string;
  }>();
  const queryClient = useQueryClient();
  const requirement = useRequirement(projectId, requirementId);
  const [editing, setEditing] = useState(false);
  const [deciding, setDeciding] = useState<"approved" | "rejected" | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const base = `/${orgSlug}/p/${projectId}`;

  async function change(call: () => Promise<Detail>, done?: string) {
    setMessage(null);
    try {
      queryClient.setQueryData(requirementKey(projectId, requirementId), await call());
      await queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
      if (done) setMessage({ ok: true, text: done });
      return true;
    } catch (err) {
      if (err instanceof ApiClientError && err.body.error === "version_conflict") {
        await queryClient.invalidateQueries({ queryKey: requirementKey(projectId, requirementId) });
      }
      setMessage({ ok: false, text: errorMessage(err) });
      return false;
    }
  }

  if (requirement.isPending) return <Skeleton className="h-64" />;
  if (requirement.isError) return <Alert variant="destructive">The requirement could not be loaded.</Alert>;
  const r = requirement.data;

  return (
    <section className="grid gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-mono text-sm text-muted-foreground">{r.code}</span>
        <h1 className="text-2xl">{r.title}</h1>
        <Badge className="bg-card">{label(r.status)}</Badge>
        <Badge className="bg-card">{approvalLabel(r)}</Badge>
        {r.priority ? <Badge className="bg-card">priority {r.priority}</Badge> : null}
        <span className="ml-auto flex gap-2">
          <Button asChild variant="ghost">
            <Link href={`${base}/requirements/${r.id}/trace`}>Traceability</Link>
          </Button>
          <Button asChild variant="ghost">
            <Link href={`${base}/requirements/${r.id}/versions`}>History · v{r.version}</Link>
          </Button>
          {r.can_edit && !r.change_request_required && !editing ? (
            <Button variant="outline" onClick={() => setEditing(true)}>
              Edit
            </Button>
          ) : null}
        </span>
      </div>
      {message ? <Alert variant={message.ok ? "default" : "destructive"}>{message.text}</Alert> : null}
      {r.approval_status !== "approved" && r.approved_version ? (
        <Alert>
          v{r.approved_version} is the approved version; v{r.version} is a change not yet approved.{" "}
          <Link
            href={`${base}/requirements/${r.id}/versions?from=${r.approved_version}&to=${r.version}`}
            className="underline"
          >
            Compare
          </Link>
        </Alert>
      ) : null}

      {editing ? (
        <EditForm
          requirement={r}
          onCancel={() => setEditing(false)}
          onSave={async (body) => {
            const saved = await change(
              () =>
                api.call(
                  updateRequirementRoute,
                  {
                    params: { requirementId: r.id },
                    body,
                  },
                  { ifMatch: r.version },
                ),
              "Saved.",
            );
            if (saved) setEditing(false);
          }}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          <Field title="Description" text={r.description} />
          <Field title="Acceptance criteria" text={r.acceptance_criteria} />
        </div>
      )}

      {r.can_decide || r.can_edit || r.can_request_approval ? (
        <div className="flex flex-wrap items-center gap-2">
          {r.can_request_approval && r.approval_status === "not_requested" ? (
            <Button
              variant="outline"
              onClick={() =>
                change(async () => {
                  await api.call(requestApprovalRoute, {
                    params: { projectId },
                    body: { entity_type: "requirement", entity_id: r.id, approval_type: "internal" },
                  });
                  return api.call(getRequirementRoute, { params: { requirementId: r.id } });
                }, `Approval of v${r.version} requested.`)
              }
            >
              Ask for approval
            </Button>
          ) : null}
          {r.can_request_approval ? (
            <Button
              variant="outline"
              onClick={() =>
                change(async () => {
                  await api.call(requestApprovalRoute, {
                    params: { projectId },
                    body: { entity_type: "requirement", entity_id: r.id, approval_type: "client" },
                  });
                  return api.call(getRequirementRoute, { params: { requirementId: r.id } });
                }, `The client is asked to approve v${r.version}.`)
              }
            >
              Ask client to approve
            </Button>
          ) : null}
          {r.can_decide ? (
            <>
              <Button onClick={() => setDeciding("approved")}>Approve v{r.version}</Button>
              <Button variant="outline" onClick={() => setDeciding("rejected")}>
                Reject v{r.version}
              </Button>
            </>
          ) : null}
          {r.can_edit ? (
            <NativeSelect
              aria-label="Set status"
              className="ml-auto w-48"
              value=""
              onChange={(e) => {
                const status = e.target.value as (typeof REQUIREMENT_SET_STATUSES)[number];
                if (!status) return;
                change(
                  () =>
                    api.call(
                      updateRequirementRoute,
                      {
                        params: { requirementId: r.id },
                        body: { status },
                      },
                      { ifMatch: r.version },
                    ),
                  `Marked ${label(status)}.`,
                );
              }}
            >
              <option value="">Set status…</option>
              {REQUIREMENT_SET_STATUSES.filter((s) => s !== r.status).map((s) => (
                <option key={s} value={s}>
                  {label(s)}
                </option>
              ))}
            </NativeSelect>
          ) : null}
        </div>
      ) : null}

      <RequirementChangeRequests projectId={projectId} requirement={r} base={base} />

      <LinkedTasks requirement={r} base={base} onChange={change} />

      <RequirementDesigns projectId={projectId} requirementId={r.id} base={base} />

      <RequirementQa projectId={projectId} requirement={r} base={base} />

      <p className="text-xs text-muted-foreground">
        Created by {r.created_by?.name ?? "unknown"} on {new Date(r.created_at).toLocaleDateString("en")}
      </p>

      <Dialog open={deciding !== null} onOpenChange={(open) => (open ? null : setDeciding(null))}>
        {deciding ? (
          <DecisionDialog
            requirement={r}
            decision={deciding}
            onDecide={async (comment) => {
              const done = await change(
                () =>
                  api.call(decideRequirementVersionRoute, {
                    params: { requirementId: r.id, version: r.version },
                    body: { decision: deciding, comment: comment.trim() || null },
                  }),
                deciding === "approved" ? `v${r.version} approved.` : `v${r.version} rejected.`,
              );
              if (done) setDeciding(null);
            }}
          />
        ) : null}
      </Dialog>
    </section>
  );
}

function Field({ title, text }: { title: string; text: string }) {
  return (
    <Panel title={title}>
      {text ? (
        <p className="whitespace-pre-wrap rounded-md border bg-card p-3 text-sm">{text}</p>
      ) : (
        <p className="text-sm text-muted-foreground">None yet.</p>
      )}
    </Panel>
  );
}

type Edit = { title: string; description: string; acceptance_criteria: string; priority: Detail["priority"] };

function EditForm({
  requirement: r,
  onSave,
  onCancel,
}: {
  requirement: Detail;
  onSave: (body: Edit) => Promise<void>;
  onCancel: () => void;
}) {
  const [values, setValues] = useState<Edit>({
    title: r.title,
    description: r.description,
    acceptance_criteria: r.acceptance_criteria,
    priority: r.priority,
  });
  const set = (patch: Partial<Edit>) => setValues((v) => ({ ...v, ...patch }));

  function submit(event: FormEvent) {
    event.preventDefault();
    onSave(values);
  }

  return (
    <form onSubmit={submit} className="grid gap-3 rounded-md border p-3" aria-label="Edit requirement">
      <label htmlFor="req-title" className="text-sm font-medium">
        Title
      </label>
      <Input id="req-title" required value={values.title} onChange={(e) => set({ title: e.target.value })} />
      <label htmlFor="req-description" className="text-sm font-medium">
        Description
      </label>
      <textarea
        id="req-description"
        className="min-h-24 rounded-md border bg-card p-2 text-sm"
        value={values.description}
        onChange={(e) => set({ description: e.target.value })}
      />
      <label htmlFor="req-criteria" className="text-sm font-medium">
        Acceptance criteria
      </label>
      <textarea
        id="req-criteria"
        className="min-h-24 rounded-md border bg-card p-2 text-sm"
        value={values.acceptance_criteria}
        onChange={(e) => set({ acceptance_criteria: e.target.value })}
      />
      <label htmlFor="req-priority" className="text-sm font-medium">
        Priority
      </label>
      <NativeSelect
        id="req-priority"
        className="w-48"
        value={values.priority ?? ""}
        onChange={(e) => set({ priority: (e.target.value || null) as Detail["priority"] })}
      >
        <option value="">None</option>
        {TASK_PRIORITIES.map((p) => (
          <option key={p} value={p}>
            {p}
          </option>
        ))}
      </NativeSelect>
      <div className="flex gap-2">
        <Button type="submit">Save</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function DecisionDialog({
  requirement: r,
  decision,
  onDecide,
}: {
  requirement: Detail;
  decision: "approved" | "rejected";
  onDecide: (comment: string) => Promise<void>;
}) {
  const [comment, setComment] = useState("");
  const verb = decision === "approved" ? "Approve" : "Reject";
  return (
    <DialogContent
      title={`${verb} ${r.code} v${r.version}?`}
      description={
        decision === "approved"
          ? "The approved version can no longer change; later changes need an approved change request."
          : "The version stays in history as rejected; an edit makes a new version."
      }
    >
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onDecide(comment);
        }}
      >
        <label htmlFor="decision-comment" className="text-sm font-medium">
          Comment <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <textarea
          id="decision-comment"
          className="min-h-20 rounded-md border bg-card p-2 text-sm"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
        />
        <div className="flex justify-end gap-2">
          <DialogClose asChild>
            <Button type="button" variant="ghost">
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit">{verb}</Button>
        </div>
      </form>
    </DialogContent>
  );
}

function LinkedTasks({
  requirement: r,
  base,
  onChange,
}: {
  requirement: Detail;
  base: string;
  onChange: (call: () => Promise<Detail>) => Promise<boolean>;
}) {
  const { projectId } = useParams<{ projectId: string }>();
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState("");
  const candidates = useQuery({
    queryKey: [...projectKey(projectId), "tasks", "picker", q],
    enabled: adding,
    queryFn: () =>
      api.call(listTasksRoute, { params: { projectId }, query: { q: q.trim() || undefined, limit: 20 } }),
  });
  const linked = new Set(r.tasks.map((t) => t.id));

  return (
    <Panel
      title="Linked tasks"
      aside={
        r.can_link && !adding ? (
          <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
            + Link task
          </Button>
        ) : null
      }
    >
      {adding ? (
        <div className="grid gap-2 rounded-md border p-2">
          <Input
            aria-label="Find a task to link"
            placeholder="Search title or ID"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <ul className="grid gap-1">
            {(candidates.data?.items ?? [])
              .filter((c) => !linked.has(c.id))
              .map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className="text-left text-sm hover:underline"
                    onClick={async () => {
                      if (
                        await onChange(() =>
                          api.call(linkRequirementTaskRoute, {
                            params: { requirementId: r.id, taskId: c.id },
                          }),
                        )
                      ) {
                        setAdding(false);
                      }
                    }}
                  >
                    Link: {c.external_id ? `${c.external_id} · ` : ""}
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
      {r.tasks.length === 0 ? (
        <p className="text-sm text-muted-foreground">No tasks linked yet.</p>
      ) : (
        <ul className="grid gap-1">
          {r.tasks.map((t) => (
            <li key={t.id} className="flex items-center gap-2 text-sm">
              {t.external_id ? (
                <span className="font-mono text-xs text-muted-foreground">{t.external_id}</span>
              ) : null}
              <Link href={`${base}/tasks/${t.id}`} className="hover:underline">
                {t.title}
              </Link>
              <StatusPill status={t.status} />
              {r.can_link ? (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Unlink ${t.title}`}
                  onClick={() =>
                    onChange(async () => {
                      await api.call(unlinkRequirementTaskRoute, {
                        params: { requirementId: r.id, taskId: t.id },
                      });
                      return api.call(getRequirementRoute, { params: { requirementId: r.id } });
                    })
                  }
                >
                  unlink
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
