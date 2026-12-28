"use client";

import {
  acceptTaskCommentRoute,
  createTaskCommentRoute,
  listTaskCommentsRoute,
  listTaskHistoryRoute,
  type TaskDetail,
  type TaskVersion,
} from "@pip/contracts";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Markdown } from "@/components/documents/markdown";
import { ago } from "@/components/documents/shared";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, Td, Th } from "@/components/ui/table";
import { api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { cn } from "@/lib/utils";
import { AgentBadge } from "./markers";
import { label, taskKey } from "./shared";

/** Comments (oldest first, 50 a page) and history (newest first, 50 a page) of a task (FR-5.3, FR-5.5). */
export function TaskActivity({
  task,
  projectId,
  canComment,
  canAccept,
}: {
  task: TaskDetail;
  projectId: string;
  canComment: boolean;
  canAccept: boolean;
}) {
  const [tab, setTab] = useState<"comments" | "history">("comments");
  return (
    <section className="grid gap-2" aria-label="Comments and history">
      <div role="tablist" aria-label="Task activity" className="flex gap-1 border-b">
        {(
          [
            ["comments", `Comments (${task.comment_count})`],
            ["history", `History (${task.version})`],
          ] as const
        ).map(([key, text]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={cn(
              "-mb-px border-b-2 px-3 py-1.5 text-sm",
              tab === key ? "border-primary font-medium" : "border-transparent text-muted-foreground",
            )}
            onClick={() => setTab(key)}
          >
            {text}
          </button>
        ))}
      </div>
      {tab === "comments" ? (
        <Comments task={task} projectId={projectId} canComment={canComment} canAccept={canAccept} />
      ) : (
        <History task={task} projectId={projectId} />
      )}
    </section>
  );
}

function Comments({
  task,
  projectId,
  canComment,
  canAccept,
}: {
  task: TaskDetail;
  projectId: string;
  canComment: boolean;
  canAccept: boolean;
}) {
  const queryClient = useQueryClient();
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const comments = useInfiniteQuery({
    queryKey: [...taskKey(projectId, task.id), "comments"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.call(listTaskCommentsRoute, {
        params: { taskId: task.id },
        query: { cursor: pageParam, limit: 50 },
      }),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const items = comments.data?.pages.flatMap((p) => p.items) ?? [];

  async function act(call: () => Promise<unknown>) {
    setError(null);
    try {
      await call();
      await queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (await act(() => api.call(createTaskCommentRoute, { params: { taskId: task.id }, body: { body } }))) {
      setBody("");
    }
  }

  return (
    <div className="grid gap-3">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {comments.isPending ? <Skeleton className="h-16" /> : null}
      {comments.data && items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No comments yet.</p>
      ) : null}
      <ul className="grid gap-3" aria-label="Comments">
        {items.map((c) => (
          <li key={c.id} className="grid gap-1 rounded-md border p-3">
            <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{c.author.name}</span>
              <AgentBadge agent={c.agent} />
              {ago(c.created_at)}
              {c.agent && !c.agent.accepted_at && canAccept ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="ml-auto"
                  onClick={() => act(() => api.call(acceptTaskCommentRoute, { params: { commentId: c.id } }))}
                >
                  Accept
                </Button>
              ) : null}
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
      {canComment ? (
        <form onSubmit={submit} className="grid gap-2">
          <textarea
            aria-label="Comment"
            placeholder="Write a comment… (Markdown)"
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
    </div>
  );
}

const show = (value: unknown) => {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return value.length === 0 ? "—" : value.join(", ");
  return typeof value === "object" ? JSON.stringify(value) : String(value);
};

const actorName = (v: TaskVersion) =>
  v.actor.type === "system"
    ? "sync"
    : v.actor.type === "agent"
      ? `Agent via ${v.actor.name ?? "token"}`
      : (v.actor.name ?? "someone");

function History({ task, projectId }: { task: TaskDetail; projectId: string }) {
  const history = useInfiniteQuery({
    queryKey: [...taskKey(projectId, task.id), "history"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.call(listTaskHistoryRoute, {
        params: { taskId: task.id },
        query: { cursor: pageParam, limit: 50 },
      }),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const items = history.data?.pages.flatMap((p) => p.items) ?? [];
  if (history.isPending) return <Skeleton className="h-16" />;
  return (
    <div className="grid gap-2">
      <Table aria-label="History">
        <thead>
          <tr>
            <Th>When</Th>
            <Th>Who</Th>
            <Th>Change</Th>
          </tr>
        </thead>
        <tbody>
          {items.map((v) => (
            <tr key={v.version}>
              <Td className="whitespace-nowrap">{ago(v.created_at)}</Td>
              <Td>{actorName(v)}</Td>
              <Td>
                {v.version === 1 ? (
                  "created · v1"
                ) : (
                  <ul>
                    {v.changes.map((c) => (
                      <li key={c.field}>
                        {label(c.field)}: {show(c.before)} → {show(c.after)}
                      </li>
                    ))}
                  </ul>
                )}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      {history.hasNextPage ? (
        <Button
          size="sm"
          variant="outline"
          className="justify-self-start"
          onClick={() => history.fetchNextPage()}
        >
          Load older
        </Button>
      ) : null}
    </div>
  );
}
