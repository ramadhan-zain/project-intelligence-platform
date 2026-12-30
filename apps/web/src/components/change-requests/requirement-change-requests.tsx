"use client";

// Change requests of one requirement (T-081, FR-5.8, FR-5.9, BR-011; OQ-176, OQ-177). Once a version is approved
// the requirement changes only through an approved change request: managers propose the new content with a reason
// and its impact, submit it, and approve or reject it; approving makes the requirement's next version. Each row
// says who raised it (a person, an agent, a client) in words.
import {
  type ChangeRequest,
  createChangeRequestRoute,
  decideChangeRequestRoute,
  listChangeRequestsRoute,
  type ProposedChange,
  type RequirementDetail,
  submitChangeRequestRoute,
  TASK_PRIORITIES,
  withdrawChangeRequestRoute,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import { label, requirementKey } from "@/components/requirements/shared";
import { Panel } from "@/components/tasks/panel";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";

const ORIGIN_LABELS: Record<ChangeRequest["created_via"], string> = {
  user: "",
  agent: "raised by an agent",
  share: "raised by the client",
};

const FIELD_LABELS: Record<keyof ProposedChange, string> = {
  title: "Title",
  description: "Description",
  acceptance_criteria: "Acceptance criteria",
  priority: "Priority",
};

export function RequirementChangeRequests({
  projectId,
  requirement: r,
  base,
}: {
  projectId: string;
  requirement: RequirementDetail;
  base: string;
}) {
  const queryClient = useQueryClient();
  const key = [...requirementKey(projectId, r.id), "change-requests"] as const;
  const list = useQuery({
    queryKey: key,
    queryFn: () =>
      api.call(listChangeRequestsRoute, {
        params: { projectId },
        query: { requirement_id: r.id, limit: 100 },
      }),
  });
  const [proposing, setProposing] = useState(false);
  const [deciding, setDeciding] = useState<{ cr: ChangeRequest; decision: "approved" | "rejected" } | null>(
    null,
  );
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function act(call: () => Promise<ChangeRequest>, done: string) {
    setMessage(null);
    try {
      await call();
      await queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
      setMessage({ ok: true, text: done });
      return true;
    } catch (err) {
      setMessage({ ok: false, text: errorMessage(err) });
      return false;
    }
  }

  const items = list.data?.items ?? [];
  if (!r.change_request_required && items.length === 0) return null;

  return (
    <Panel
      title="Change requests"
      aside={
        r.can_propose_change && !proposing ? (
          <Button size="sm" variant="ghost" onClick={() => setProposing(true)}>
            + Propose change
          </Button>
        ) : null
      }
    >
      {r.change_request_required ? (
        <p className="text-sm text-muted-foreground">
          v{r.approved_version} is approved: its content changes only through an approved change request.
        </p>
      ) : null}
      {message ? <Alert variant={message.ok ? "default" : "destructive"}>{message.text}</Alert> : null}
      {proposing ? (
        <ProposeForm
          requirement={r}
          onCancel={() => setProposing(false)}
          onSave={async (body) => {
            const saved = await act(
              () => api.call(createChangeRequestRoute, { params: { projectId }, body }),
              body.submit ? "Change request submitted for decision." : "Change request saved as a draft.",
            );
            if (saved) setProposing(false);
          }}
        />
      ) : null}
      {list.isError ? <Alert variant="destructive">Change requests could not be loaded.</Alert> : null}
      {items.length === 0 && !proposing ? (
        <p className="text-sm text-muted-foreground">No change requests yet.</p>
      ) : (
        <ul className="grid gap-2">
          {items.map((cr) => (
            <li key={cr.id} className="grid gap-1 rounded-md border p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-muted-foreground">{cr.code}</span>
                <span className="font-medium">{cr.title}</span>
                <Badge className="bg-card">{label(cr.status)}</Badge>
                {ORIGIN_LABELS[cr.created_via] ? (
                  <span className="text-xs text-muted-foreground">{ORIGIN_LABELS[cr.created_via]}</span>
                ) : null}
                <span className="ml-auto flex gap-2">
                  {cr.can_edit && cr.status === "draft" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        act(
                          () => api.call(submitChangeRequestRoute, { params: { changeRequestId: cr.id } }),
                          `${cr.code} submitted.`,
                        )
                      }
                    >
                      Submit
                    </Button>
                  ) : null}
                  {cr.can_decide ? (
                    <>
                      <Button size="sm" onClick={() => setDeciding({ cr, decision: "approved" })}>
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setDeciding({ cr, decision: "rejected" })}
                      >
                        Reject
                      </Button>
                    </>
                  ) : null}
                  {cr.can_edit ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        act(
                          () => api.call(withdrawChangeRequestRoute, { params: { changeRequestId: cr.id } }),
                          `${cr.code} withdrawn.`,
                        )
                      }
                    >
                      Withdraw
                    </Button>
                  ) : null}
                </span>
              </div>
              {cr.reason ? <p className="text-muted-foreground">Reason: {cr.reason}</p> : null}
              {cr.description ? <p className="whitespace-pre-wrap">{cr.description}</p> : null}
              <Proposal proposed={cr.proposed} />
              {cr.impact.length > 0 ? (
                <p className="text-muted-foreground">
                  Impact:{" "}
                  {cr.impact
                    .map((i) => [label(i.entity_type), i.note].filter(Boolean).join(": "))
                    .join(" · ")}
                </p>
              ) : null}
              <p className="text-xs text-muted-foreground">
                {cr.created_by ? `By ${cr.created_by.name}, ` : ""}
                {new Date(cr.created_at).toLocaleDateString("en")}
                {cr.decision
                  ? ` · ${cr.decision.status} by ${cr.decision.by?.name ?? "unknown"}${
                      cr.decision.comment ? `: “${cr.decision.comment}”` : ""
                    }`
                  : ""}
                {cr.resulting_version ? (
                  <>
                    {" · "}
                    <Link
                      href={`${base}/requirements/${r.id}/versions?from=${cr.base_version ?? 1}&to=${cr.resulting_version}`}
                      className="underline"
                    >
                      made v{cr.resulting_version}
                    </Link>
                  </>
                ) : null}
              </p>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={deciding !== null} onOpenChange={(open) => (open ? null : setDeciding(null))}>
        {deciding ? (
          <DecideDialog
            changeRequest={deciding.cr}
            decision={deciding.decision}
            onDecide={async (comment) => {
              const { cr, decision } = deciding;
              const done = await act(
                async () => {
                  const decided = await api.call(decideChangeRequestRoute, {
                    params: { changeRequestId: cr.id },
                    body: { decision, comment: comment.trim() || null },
                  });
                  await queryClient.invalidateQueries({ queryKey: requirementKey(projectId, r.id) });
                  return decided;
                },
                decision === "approved"
                  ? `${cr.code} approved: the requirement has a new version.`
                  : `${cr.code} rejected.`,
              );
              if (done) setDeciding(null);
            }}
          />
        ) : null}
      </Dialog>
    </Panel>
  );
}

function Proposal({ proposed }: { proposed: ProposedChange | null }) {
  if (!proposed) return <p className="text-muted-foreground">No content proposed yet.</p>;
  const fields = Object.entries(proposed) as [keyof ProposedChange, string | null][];
  return (
    <dl className="grid gap-1 rounded-md bg-muted/40 p-2">
      {fields.map(([field, value]) => (
        <div key={field}>
          <dt className="text-xs font-medium">Proposed {FIELD_LABELS[field].toLowerCase()}</dt>
          <dd className="whitespace-pre-wrap">{value ?? "none"}</dd>
        </div>
      ))}
    </dl>
  );
}

type ProposeBody = {
  requirement_id: string;
  title: string;
  reason: string;
  description: string;
  proposed: ProposedChange | null;
  submit: boolean;
};

function ProposeForm({
  requirement: r,
  onSave,
  onCancel,
}: {
  requirement: RequirementDetail;
  onSave: (body: ProposeBody) => Promise<void>;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState("");
  const [reason, setReason] = useState("");
  const [description, setDescription] = useState("");
  const [content, setContent] = useState({
    title: r.title,
    description: r.description,
    acceptance_criteria: r.acceptance_criteria,
    priority: r.priority,
  });
  const set = (patch: Partial<typeof content>) => setContent((c) => ({ ...c, ...patch }));

  function proposed(): ProposedChange | null {
    const out: ProposedChange = {};
    if (content.title !== r.title) out.title = content.title;
    if (content.description !== r.description) out.description = content.description;
    if (content.acceptance_criteria !== r.acceptance_criteria)
      out.acceptance_criteria = content.acceptance_criteria;
    if (content.priority !== r.priority) out.priority = content.priority;
    return Object.keys(out).length > 0 ? out : null;
  }

  function submit(event: FormEvent, now: boolean) {
    event.preventDefault();
    onSave({ requirement_id: r.id, title, reason, description, proposed: proposed(), submit: now });
  }

  return (
    <form
      onSubmit={(e) => submit(e, true)}
      className="grid gap-3 rounded-md border p-3"
      aria-label="Propose a change"
    >
      <label htmlFor="cr-title" className="text-sm font-medium">
        Change request title
      </label>
      <Input id="cr-title" required value={title} onChange={(e) => setTitle(e.target.value)} />
      <label htmlFor="cr-reason" className="text-sm font-medium">
        Reason
      </label>
      <Input id="cr-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      <label htmlFor="cr-description" className="text-sm font-medium">
        Description <span className="font-normal text-muted-foreground">(optional)</span>
      </label>
      <textarea
        id="cr-description"
        className="min-h-16 rounded-md border bg-card p-2 text-sm"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <fieldset className="grid gap-2 rounded-md border p-2">
        <legend className="px-1 text-sm font-medium">The requirement as it should read</legend>
        <label htmlFor="cr-new-title" className="text-sm">
          Title
        </label>
        <Input
          id="cr-new-title"
          required
          value={content.title}
          onChange={(e) => set({ title: e.target.value })}
        />
        <label htmlFor="cr-new-description" className="text-sm">
          Description
        </label>
        <textarea
          id="cr-new-description"
          className="min-h-20 rounded-md border bg-card p-2 text-sm"
          value={content.description}
          onChange={(e) => set({ description: e.target.value })}
        />
        <label htmlFor="cr-new-criteria" className="text-sm">
          Acceptance criteria
        </label>
        <textarea
          id="cr-new-criteria"
          className="min-h-20 rounded-md border bg-card p-2 text-sm"
          value={content.acceptance_criteria}
          onChange={(e) => set({ acceptance_criteria: e.target.value })}
        />
        <label htmlFor="cr-new-priority" className="text-sm">
          Priority
        </label>
        <NativeSelect
          id="cr-new-priority"
          className="w-48"
          value={content.priority ?? ""}
          onChange={(e) => set({ priority: (e.target.value || null) as RequirementDetail["priority"] })}
        >
          <option value="">None</option>
          {TASK_PRIORITIES.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </NativeSelect>
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit">Submit for decision</Button>
        <Button type="button" variant="outline" onClick={(e) => submit(e, false)}>
          Save draft
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function DecideDialog({
  changeRequest: cr,
  decision,
  onDecide,
}: {
  changeRequest: ChangeRequest;
  decision: "approved" | "rejected";
  onDecide: (comment: string) => Promise<void>;
}) {
  const [comment, setComment] = useState("");
  const verb = decision === "approved" ? "Approve" : "Reject";
  return (
    <DialogContent
      title={`${verb} ${cr.code}?`}
      description={
        decision === "approved"
          ? "The proposed content becomes the requirement's next version, approved; the versions before stay as they are."
          : "The requirement stays as it is; the change request is kept as rejected."
      }
    >
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onDecide(comment);
        }}
      >
        <label htmlFor="cr-decision-comment" className="text-sm font-medium">
          Comment <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <textarea
          id="cr-decision-comment"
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
