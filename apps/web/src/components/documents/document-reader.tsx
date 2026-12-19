"use client";

import { type DocumentDetail, getDocumentRoute } from "@pip/contracts";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorCode } from "@/lib/api";
import { Markdown } from "./markdown";
import { DocumentMarkers } from "./markers";
import { documentKey, label } from "./shared";

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

export function useDocument(projectId: string, documentId: string) {
  return useQuery<DocumentDetail>({
    queryKey: documentKey(projectId, documentId),
    queryFn: () => api.call(getDocumentRoute, { params: { documentId } }),
  });
}

/**
 * S-10 reader (R-23). A synchronized document says where to edit it; generated content sits on a hatched panel
 * marked as derived (BR-013); agent content carries the Agent badge (BR-012).
 */
export function DocumentReader() {
  const { orgSlug, projectId, docId } = useParams<{ orgSlug: string; projectId: string; docId: string }>();
  const doc = useDocument(projectId, docId);
  const base = `/${orgSlug}/p/${projectId}/docs`;

  if (doc.isPending) return <Skeleton className="h-48" />;
  if (doc.isError) {
    return (
      <Alert variant="destructive">
        {errorCode(doc.error) === "not_found"
          ? "Document not found, or you may not read it."
          : "The document could not be loaded."}
      </Alert>
    );
  }
  const d = doc.data;
  const native = d.origin === "platform";
  return (
    <article className="grid gap-4">
      <Link href={base} className="text-sm text-primary hover:underline">
        ← Documents
      </Link>
      <header className="grid gap-2 rounded-md border bg-card p-4">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl">{d.title}</h1>
          <span className="text-xs text-muted-foreground">{label(d.type)}</span>
          <span className="ml-auto flex gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href={`${base}/${d.id}/versions`}>Versions ({d.version})</Link>
            </Button>
            {d.editable_fields.length > 0 ? (
              <Button asChild size="sm">
                <Link href={`${base}/${d.id}/edit`}>Edit</Link>
              </Button>
            ) : null}
            {d.source_url ? (
              <Button asChild variant="ghost" size="sm">
                <a href={d.source_url} target="_blank" rel="noreferrer">
                  Open at source ↗
                </a>
              </Button>
            ) : null}
          </span>
        </div>
        <DocumentMarkers doc={d} />
        <p className="text-xs text-muted-foreground">
          {d.source_path ? (
            <>
              <span className="font-mono">{d.source_path}</span>
              {d.source_commit ? <span className="font-mono"> @ {d.source_commit.slice(0, 7)}</span> : null} ·{" "}
            </>
          ) : null}
          v{d.version} · updated {dateFormat.format(new Date(d.updated_at))}
          {d.updated_by ? ` by ${d.updated_by.name}` : ""} · visibility {d.visibility}
        </p>
        {!native && d.origin !== "generated" && d.origin !== "agent" ? (
          <Alert>🔒 Synchronized from its source: edit it there; changes arrive with the next sync.</Alert>
        ) : null}
      </header>
      {d.origin === "generated" ? (
        <div
          className="grid gap-2 rounded-md border border-dashed p-4"
          style={{
            borderColor: "var(--prov-generated)",
            backgroundImage:
              "repeating-linear-gradient(135deg, transparent 0 10px, rgb(124 58 237 / 0.05) 10px 20px)",
          }}
        >
          <p className="text-xs text-[color:var(--prov-generated)]">
            Derived by {d.generator ?? "a generator"} — not a source document.
          </p>
          <Markdown source={d.content} />
        </div>
      ) : (
        <div className="rounded-md border bg-card p-4">
          {d.content ? (
            <Markdown source={d.content} />
          ) : (
            <p className="text-sm text-muted-foreground">Empty document.</p>
          )}
        </div>
      )}
      {d.links.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          Linked: {d.links.map((l) => `${label(l.entity_type)} ${l.entity_id.slice(0, 8)}`).join(" · ")}
        </p>
      ) : null}
    </article>
  );
}
