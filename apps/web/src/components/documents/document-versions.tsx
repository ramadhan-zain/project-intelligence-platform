"use client";

import {
  type DocumentDiff,
  type DocumentVersion,
  diffDocumentRoute,
  type ListResponse,
  listDocumentVersionsRoute,
  restoreDocumentVersionRoute,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, Td, Th } from "@/components/ui/table";
import { api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { cn } from "@/lib/utils";
import { useDocument } from "./document-reader";
import { ago } from "./shared";

type Line = NonNullable<DocumentDiff["lines"]>[number];

/**
 * S-10 versions and diff (FR-11.4, FR-11.5): pick any two versions, see the line diff side by side or inline
 * (removed lines struck through with "−", added lines bold with "+": not colour alone), restore a version of a
 * native document as a new one.
 */
export function DocumentVersions() {
  const { orgSlug, projectId, docId } = useParams<{ orgSlug: string; projectId: string; docId: string }>();
  const queryClient = useQueryClient();
  const doc = useDocument(projectId, docId);
  const versions = useQuery<ListResponse<DocumentVersion>>({
    queryKey: [...projectKey(projectId), "document", docId, "versions"],
    queryFn: () =>
      api.call(listDocumentVersionsRoute, { params: { documentId: docId }, query: { limit: 50 } }),
  });
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const [mode, setMode] = useState<"side" | "inline">("side");
  const [restoring, setRestoring] = useState<number | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const items = versions.data?.items;
    if (!items || to !== null) return;
    setTo(items[0]?.version ?? null);
    setFrom(items[1]?.version ?? items[0]?.version ?? null);
  }, [versions.data, to]);

  const diff = useQuery<DocumentDiff>({
    queryKey: [...projectKey(projectId), "document", docId, "diff", from, to],
    queryFn: () =>
      api.call(diffDocumentRoute, {
        params: { documentId: docId },
        query: { from: from as number, to: to as number },
      }),
    enabled: from !== null && to !== null,
  });

  async function restore(version: number) {
    setMessage(null);
    try {
      const restored = await api.call(restoreDocumentVersionRoute, {
        params: { documentId: docId, version },
      });
      setRestoring(null);
      await queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
      setTo(restored.version);
      setFrom(version);
      setMessage({ ok: true, text: `Restored v${version} as v${restored.version}.` });
    } catch (err) {
      setRestoring(null);
      setMessage({ ok: false, text: errorMessage(err) });
    }
  }

  if (doc.isPending || versions.isPending) return <Skeleton className="h-64" />;
  if (doc.isError || versions.isError)
    return <Alert variant="destructive">The versions could not be loaded.</Alert>;
  const lines = diff.data?.lines;
  const added = lines?.filter((l) => l.op === "insert").length ?? 0;
  const removed = lines?.filter((l) => l.op === "delete").length ?? 0;
  const restoreTarget = from !== null && from !== doc.data.version ? from : null;

  return (
    <section className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl">{doc.data.title} · versions</h1>
        <Button asChild variant="ghost" className="ml-auto">
          <Link href={`/${orgSlug}/p/${projectId}/docs/${docId}`}>Back to document</Link>
        </Button>
      </div>
      {message ? <Alert variant={message.ok ? "default" : "destructive"}>{message.text}</Alert> : null}
      <div className="grid gap-4 lg:grid-cols-[22rem_1fr]">
        <Table>
          <thead>
            <tr>
              <Th>From</Th>
              <Th>To</Th>
              <Th>Version</Th>
              <Th>Who · when</Th>
            </tr>
          </thead>
          <tbody>
            {versions.data.items.map((v) => (
              <tr key={v.version}>
                <Td>
                  <input
                    type="radio"
                    name="from"
                    aria-label={`From v${v.version}`}
                    checked={from === v.version}
                    onChange={() => setFrom(v.version)}
                  />
                </Td>
                <Td>
                  <input
                    type="radio"
                    name="to"
                    aria-label={`To v${v.version}`}
                    checked={to === v.version}
                    onChange={() => setTo(v.version)}
                  />
                </Td>
                <Td>
                  <b>v{v.version}</b>
                  {v.version === doc.data.version ? (
                    <span className="text-muted-foreground"> current</span>
                  ) : null}
                </Td>
                <Td className="text-xs">
                  {v.actor.type === "system" ? (
                    <span className="font-mono">
                      {v.source_commit ? `commit ${v.source_commit.slice(0, 7)}` : "sync"}
                    </span>
                  ) : (
                    v.actor.name
                  )}{" "}
                  · {ago(v.created_at)}
                  {v.version === 1 ? " · created" : ""}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
        <div className="grid content-start gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <b>
              v{from} → v{to}
            </b>
            {lines ? (
              <span className="text-xs text-muted-foreground">
                {added} line{added === 1 ? "" : "s"} added · {removed} removed
                {diff.data && diff.data.from.title !== diff.data.to.title
                  ? " · title changed"
                  : " · title unchanged"}
              </span>
            ) : null}
            <span className="ml-auto flex gap-1">
              <Button
                type="button"
                size="sm"
                variant={mode === "side" ? "secondary" : "ghost"}
                onClick={() => setMode("side")}
              >
                Side by side
              </Button>
              <Button
                type="button"
                size="sm"
                variant={mode === "inline" ? "secondary" : "ghost"}
                onClick={() => setMode("inline")}
              >
                Inline
              </Button>
            </span>
          </div>
          {diff.isPending && from !== null ? <Skeleton className="h-32" /> : null}
          {diff.data && lines === null ? (
            <Alert>These versions are too large to compare line by line; both are shown in full.</Alert>
          ) : null}
          {diff.data ? (
            mode === "inline" && lines ? (
              <DiffPanel lines={lines} label="Inline diff" />
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                <DiffPanel
                  lines={lines ? lines.filter((l) => l.op !== "insert") : plain(diff.data.from.content)}
                  label={`v${from}`}
                />
                <DiffPanel
                  lines={lines ? lines.filter((l) => l.op !== "delete") : plain(diff.data.to.content)}
                  label={`v${to}`}
                />
              </div>
            )
          ) : null}
          {doc.data.can_restore && restoreTarget !== null ? (
            <Button
              type="button"
              variant="outline"
              className="justify-self-end"
              onClick={() => setRestoring(restoreTarget)}
            >
              Restore v{restoreTarget}…
            </Button>
          ) : null}
          {doc.data.origin !== "platform" ? (
            <p className="text-xs text-muted-foreground">
              Synchronized documents are restored at their source.
            </p>
          ) : null}
        </div>
      </div>
      <Dialog open={restoring !== null} onOpenChange={(open) => (open ? null : setRestoring(null))}>
        {restoring !== null ? (
          <DialogContent
            title={`Restore v${restoring}?`}
            description={`Its content becomes v${doc.data.version + 1}; v${doc.data.version} stays in history.`}
          >
            <div className="flex justify-end gap-2">
              <DialogClose asChild>
                <Button variant="ghost">Cancel</Button>
              </DialogClose>
              <Button onClick={() => restore(restoring)}>Restore</Button>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </section>
  );
}

const plain = (content: string): Line[] => content.split("\n").map((text) => ({ op: "equal", text }));

function DiffPanel({ lines, label }: { lines: Line[]; label: string }) {
  return (
    <figure className="grid gap-1">
      <figcaption className="text-xs text-muted-foreground">{label}</figcaption>
      <pre className="overflow-x-auto rounded-md border bg-card p-3 font-mono text-xs leading-5">
        {lines.map((l, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: lines of one diff never reorder
            key={i}
            data-op={l.op}
            className={cn(
              l.op === "insert" && "bg-muted font-bold",
              l.op === "delete" && "bg-muted line-through",
            )}
          >
            {l.op === "insert" ? "+ " : l.op === "delete" ? "− " : "  "}
            {l.text}
          </div>
        ))}
      </pre>
    </figure>
  );
}
