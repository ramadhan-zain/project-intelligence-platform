"use client";

import {
  createDesignCommentRoute,
  type DesignReferenceDetail as Detail,
  decideDesignReferenceRoute,
  getDesignReferenceRoute,
  listDesignCommentsRoute,
  requestDesignReviewRoute,
  updateDesignReferenceRoute,
} from "@pip/contracts";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Markdown } from "@/components/documents/markdown";
import { ago } from "@/components/documents/shared";
import { StatusPill } from "@/components/projects/status-pill";
import { Panel } from "@/components/tasks/panel";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiClientError, api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { Progress } from "./design-view";
import { designKey, reviewLabel } from "./shared";

/**
 * One design reference (T-083, AC-21): the link to the design, what it is for, its review state and history,
 * implementation progress and design feedback. Owners, managers and designers edit it and ask for a review;
 * owners, managers and designers approve or reject the pending review (OQ-053, OQ-157).
 */
export function DesignDetailView() {
  const { orgSlug, projectId, designId } = useParams<{
    orgSlug: string;
    projectId: string;
    designId: string;
  }>();
  const queryClient = useQueryClient();
  const base = `/${orgSlug}/p/${projectId}`;
  const reference = useQuery<Detail>({
    queryKey: designKey(projectId, designId),
    queryFn: () => api.call(getDesignReferenceRoute, { params: { designReferenceId: designId } }),
  });
  const [editing, setEditing] = useState(false);
  const [deciding, setDeciding] = useState<"approved" | "rejected" | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function change(call: () => Promise<Detail>, done?: string) {
    setMessage(null);
    try {
      queryClient.setQueryData(designKey(projectId, designId), await call());
      await queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
      if (done) setMessage({ ok: true, text: done });
      return true;
    } catch (err) {
      if (err instanceof ApiClientError && err.body.error === "version_conflict") {
        await queryClient.invalidateQueries({ queryKey: designKey(projectId, designId) });
      }
      setMessage({ ok: false, text: errorMessage(err) });
      return false;
    }
  }

  if (reference.isPending) return <Skeleton className="h-64" />;
  if (reference.isError)
    return <Alert variant="destructive">The design reference could not be loaded.</Alert>;
  const r = reference.data;
  const canAsk = r.can_edit && (r.approval_status === "not_requested" || r.approval_status === "rejected");

  return (
    <section className="grid gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl">{r.title}</h1>
        <Badge className="bg-card">{reviewLabel(r.approval_status)}</Badge>
        <span className="ml-auto flex gap-2">
          <Button asChild variant="outline">
            <a href={r.url} target="_blank" rel="noopener noreferrer">
              Open design ↗
            </a>
          </Button>
          {r.can_edit && !editing ? (
            <Button variant="outline" onClick={() => setEditing(true)}>
              Edit
            </Button>
          ) : null}
        </span>
      </div>
      {message ? <Alert variant={message.ok ? "default" : "destructive"}>{message.text}</Alert> : null}
      {r.outstanding ? (
        <Alert>
          Work has started on {r.progress.started} task{r.progress.started === 1 ? "" : "s"} while this design
          is {reviewLabel(r.approval_status)}.
        </Alert>
      ) : null}

      {editing ? (
        <EditForm
          reference={r}
          onCancel={() => setEditing(false)}
          onSave={async (body) => {
            const saved = await change(
              () =>
                api.call(
                  updateDesignReferenceRoute,
                  { params: { designReferenceId: r.id }, body },
                  { ifMatch: r.version },
                ),
              body.url !== r.url && r.approval_status !== "not_requested"
                ? "Saved. The link changed, so the design needs a new review."
                : "Saved.",
            );
            if (saved) setEditing(false);
          }}
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {canAsk ? (
          <Button
            onClick={() =>
              change(
                () => api.call(requestDesignReviewRoute, { params: { designReferenceId: r.id } }),
                "Review requested.",
              )
            }
          >
            Ask for review
          </Button>
        ) : null}
        {r.can_decide ? (
          <>
            <Button onClick={() => setDeciding("approved")}>Approve design</Button>
            <Button variant="outline" onClick={() => setDeciding("rejected")}>
              Request changes
            </Button>
          </>
        ) : null}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Panel title="Designs for">
          {!r.requirement && !r.task ? (
            <p className="text-sm text-muted-foreground">Not linked to a requirement or task.</p>
          ) : (
            <ul className="grid gap-1 text-sm">
              {r.requirement ? (
                <li>
                  Requirement <span className="font-mono text-xs">{r.requirement.code}</span>{" "}
                  <Link href={`${base}/requirements/${r.requirement.id}`} className="hover:underline">
                    {r.requirement.title}
                  </Link>
                </li>
              ) : null}
              {r.task ? (
                <li className="flex flex-wrap items-center gap-2">
                  Task{" "}
                  <Link href={`${base}/tasks/${r.task.id}`} className="hover:underline">
                    {r.task.external_id ? `${r.task.external_id} · ` : ""}
                    {r.task.title}
                  </Link>
                  <StatusPill status={r.task.status} />
                </li>
              ) : null}
            </ul>
          )}
        </Panel>
        <Panel title="Implementation progress">
          <Progress progress={r.progress} />
          <p className="text-xs text-muted-foreground">
            The linked task and the tasks linked to the requirement; cancelled tasks are not counted.
          </p>
        </Panel>
      </div>

      <Panel title="Review history">
        {r.approvals.length === 0 ? (
          <p className="text-sm text-muted-foreground">No review asked for yet.</p>
        ) : (
          <ul className="grid gap-2" aria-label="Review history">
            {r.approvals.map((a) => (
              <li key={a.id} className="grid gap-1 rounded-md border p-2 text-sm">
                <span className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{a.status}</span>
                  <span>
                    asked by {a.requested_by?.name ?? "someone"} {ago(a.created_at)}
                  </span>
                  {a.approver && a.decided_at ? (
                    <span>
                      · decided by {a.approver.name} {ago(a.decided_at)}
                    </span>
                  ) : null}
                </span>
                {a.comment ? <p className="whitespace-pre-wrap">{a.comment}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Feedback reference={r} projectId={projectId} />

      <p className="text-xs text-muted-foreground">
        Published by {r.created_by?.name ?? "unknown"} on {new Date(r.created_at).toLocaleDateString("en")}
      </p>

      <Dialog open={deciding !== null} onOpenChange={(open) => (open ? null : setDeciding(null))}>
        {deciding ? (
          <DecisionDialog
            decision={deciding}
            title={r.title}
            onDecide={async (comment) => {
              const done = await change(
                () =>
                  api.call(decideDesignReferenceRoute, {
                    params: { designReferenceId: r.id },
                    body: { decision: deciding, comment: comment.trim() || null },
                  }),
                deciding === "approved" ? "Design approved." : "Changes requested.",
              );
              if (done) setDeciding(null);
            }}
          />
        ) : null}
      </Dialog>
    </section>
  );
}

type Edit = { title: string; url: string };

function EditForm({
  reference: r,
  onSave,
  onCancel,
}: {
  reference: Detail;
  onSave: (body: Edit) => Promise<void>;
  onCancel: () => void;
}) {
  const [values, setValues] = useState<Edit>({ title: r.title, url: r.url });
  function submit(event: FormEvent) {
    event.preventDefault();
    onSave(values);
  }
  return (
    <form onSubmit={submit} className="grid gap-3 rounded-md border p-3" aria-label="Edit design reference">
      {r.approval_status !== "not_requested" ? (
        <Alert>Changing the link withdraws the review: the new design needs one of its own.</Alert>
      ) : null}
      <label htmlFor="design-edit-title" className="text-sm font-medium">
        Title
      </label>
      <Input
        id="design-edit-title"
        required
        value={values.title}
        onChange={(e) => setValues((v) => ({ ...v, title: e.target.value }))}
      />
      <label htmlFor="design-edit-url" className="text-sm font-medium">
        Link
      </label>
      <Input
        id="design-edit-url"
        type="url"
        required
        value={values.url}
        onChange={(e) => setValues((v) => ({ ...v, url: e.target.value }))}
      />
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
  decision,
  title,
  onDecide,
}: {
  decision: "approved" | "rejected";
  title: string;
  onDecide: (comment: string) => Promise<void>;
}) {
  const [comment, setComment] = useState("");
  const verb = decision === "approved" ? "Approve" : "Request changes";
  return (
    <DialogContent
      title={decision === "approved" ? `Approve ${title}?` : `Request changes to ${title}?`}
      description={
        decision === "approved"
          ? "Implementation can rely on this design. A new link needs a new review."
          : "The designer can update the design and ask for a review again."
      }
    >
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onDecide(comment);
        }}
      >
        <label htmlFor="design-decision-comment" className="text-sm font-medium">
          Comment <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <textarea
          id="design-decision-comment"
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

/** Design feedback, oldest first (OQ-158). */
function Feedback({ reference: r, projectId }: { reference: Detail; projectId: string }) {
  const queryClient = useQueryClient();
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const comments = useInfiniteQuery({
    queryKey: [...designKey(projectId, r.id), "comments"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.call(listDesignCommentsRoute, {
        params: { designReferenceId: r.id },
        query: { cursor: pageParam, limit: 50 },
      }),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const items = comments.data?.pages.flatMap((p) => p.items) ?? [];

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await api.call(createDesignCommentRoute, { params: { designReferenceId: r.id }, body: { body } });
      setBody("");
      await queryClient.invalidateQueries({ queryKey: designKey(projectId, r.id) });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Panel title={`Feedback (${r.comments})`}>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {comments.isPending ? <Skeleton className="h-16" /> : null}
      {comments.data && items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No feedback yet.</p>
      ) : null}
      <ul className="grid gap-3" aria-label="Feedback comments">
        {items.map((c) => (
          <li key={c.id} className="grid gap-1 rounded-md border p-3">
            <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{c.author.name}</span>
              {ago(c.created_at)}
            </span>
            <Markdown source={c.body} />
          </li>
        ))}
      </ul>
      {comments.hasNextPage ? (
        <Button
          size="sm"
          variant="outline"
          className="justify-self-start"
          onClick={() => comments.fetchNextPage()}
        >
          Load more
        </Button>
      ) : null}
      {r.can_comment ? (
        <form onSubmit={submit} className="grid gap-2">
          <textarea
            aria-label="Write feedback"
            placeholder="Write feedback… (Markdown)"
            className="min-h-20 rounded-md border bg-card p-2 text-sm"
            required
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <Button type="submit" size="sm" className="justify-self-start">
            Comment
          </Button>
        </form>
      ) : null}
    </Panel>
  );
}
