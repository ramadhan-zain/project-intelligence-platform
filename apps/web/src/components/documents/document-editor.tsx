"use client";

import { type DocumentDetail, updateDocumentRoute } from "@pip/contracts";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorCode, errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useDocument } from "./document-reader";
import { Markdown } from "./markdown";
import { DOCUMENT_CATEGORIES, documentKey, label } from "./shared";

/**
 * S-10 editor for native documents (OQ-049): a Markdown textarea with Write / Preview, stored exactly as typed.
 * Saving sends the version read (`If-Match`); a newer version answers a conflict, shown with what changed.
 */
export function DocumentEditor() {
  const { orgSlug, projectId, docId } = useParams<{ orgSlug: string; projectId: string; docId: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const doc = useDocument(projectId, docId);
  const [draft, setDraft] = useState<{
    title: string;
    content: string;
    type: string;
    visibility: string;
  } | null>(null);
  const [baseVersion, setBaseVersion] = useState<number | null>(null);
  const [tab, setTab] = useState<"write" | "preview">("write");
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<DocumentDetail | null>(null);
  const url = `/${orgSlug}/p/${projectId}/docs/${docId}`;

  useEffect(() => {
    if (doc.data && draft === null) {
      setDraft({
        title: doc.data.title,
        content: doc.data.content,
        type: doc.data.type,
        visibility: doc.data.visibility,
      });
      setBaseVersion(doc.data.version);
    }
  }, [doc.data, draft]);

  const dirty =
    draft !== null &&
    doc.data !== undefined &&
    (draft.title !== doc.data.title ||
      draft.content !== doc.data.content ||
      draft.type !== doc.data.type ||
      draft.visibility !== doc.data.visibility);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  if (doc.isPending || draft === null || baseVersion === null) return <Skeleton className="h-64" />;
  if (doc.isError) return <Alert variant="destructive">The document could not be loaded.</Alert>;
  if (doc.data.editable_fields.length === 0) {
    return (
      <Alert>
        This document cannot be edited here: it is owned by its source, or your role does not allow it.
      </Alert>
    );
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || baseVersion === null) return;
    setError(null);
    try {
      const saved = await api.call(
        updateDocumentRoute,
        {
          params: { documentId: docId },
          body: {
            title: draft.title,
            content: draft.content,
            type: draft.type as DocumentDetail["type"],
            visibility: draft.visibility as DocumentDetail["visibility"],
          },
        },
        { ifMatch: baseVersion },
      );
      queryClient.setQueryData(documentKey(projectId, docId), saved);
      router.push(url);
    } catch (err) {
      if (errorCode(err) === "version_conflict") {
        await doc.refetch();
        setConflict((await queryClient.getQueryData(documentKey(projectId, docId))) as DocumentDetail);
      } else {
        setError(errorMessage(err));
      }
    }
  }

  return (
    <form onSubmit={save} className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl">Edit document</h1>
        <span className="text-xs text-muted-foreground">editing v{baseVersion}</span>
        <span className="ml-auto flex gap-2">
          <Button asChild variant="ghost">
            <Link href={url}>Cancel</Link>
          </Button>
          <Button type="submit">Save</Button>
        </span>
      </div>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {conflict ? (
        <Alert>
          ↻ Someone saved v{conflict.version} while you were editing. Your text is kept here;{" "}
          <Link href={`${url}/versions`} className="text-primary hover:underline">
            compare versions
          </Link>{" "}
          or{" "}
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={() => {
              setBaseVersion(conflict.version);
              setConflict(null);
            }}
          >
            save over v{conflict.version}
          </button>
          .
        </Alert>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-[1fr_16rem]">
        <div className="grid gap-3">
          <Input
            aria-label="Title"
            className="text-lg"
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            required
          />
          <div role="tablist" aria-label="Editor" className="flex gap-1 border-b">
            {(["write", "preview"] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                className={cn(
                  "px-3 py-1.5 text-sm capitalize",
                  tab === t ? "border-b-2 border-primary font-medium" : "text-muted-foreground",
                )}
                onClick={() => setTab(t)}
              >
                {t}
              </button>
            ))}
          </div>
          {tab === "write" ? (
            <textarea
              aria-label="Content"
              className="min-h-96 rounded-md border border-input bg-card p-3 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              value={draft.content}
              onChange={(e) => setDraft({ ...draft, content: e.target.value })}
            />
          ) : (
            <div className="min-h-96 rounded-md border bg-card p-3" role="tabpanel">
              <Markdown source={draft.content} />
            </div>
          )}
        </div>
        <aside className="grid content-start gap-2 text-sm">
          <label htmlFor="doc-type" className="font-medium">
            Category
          </label>
          <NativeSelect
            id="doc-type"
            value={draft.type}
            onChange={(e) => setDraft({ ...draft, type: e.target.value })}
          >
            {DOCUMENT_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {label(c)}
              </option>
            ))}
          </NativeSelect>
          <label htmlFor="doc-visibility" className="font-medium">
            Visibility
          </label>
          <NativeSelect
            id="doc-visibility"
            value={draft.visibility}
            onChange={(e) => setDraft({ ...draft, visibility: e.target.value })}
          >
            <option value="project">project</option>
            <option value="organization">organization</option>
            <option value="shared">shared</option>
            <option value="private">private (only the creator)</option>
          </NativeSelect>
          <p className="text-xs text-muted-foreground">
            Format markdown · origin platform. Leaving with unsaved changes asks first.
          </p>
        </aside>
      </div>
    </form>
  );
}
