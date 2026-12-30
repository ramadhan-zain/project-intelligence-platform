"use client";

// A shared document in the client portal (T-082, BR-014): read only, visibility `shared` only.
import { getPortalDocumentRoute, type PortalDocumentDetail } from "@pip/contracts";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Markdown } from "@/components/documents/markdown";
import { Alert } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorCode, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { NotShared, usePortalProject } from "./portal-project";

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

export function PortalDocumentView() {
  const { orgSlug, projectId, docId } = useParams<{ orgSlug: string; projectId: string; docId: string }>();
  const portal = usePortalProject(projectId);
  const doc = useQuery<PortalDocumentDetail>({
    queryKey: [...projectKey(projectId), "portal", "documents", docId],
    queryFn: () => api.call(getPortalDocumentRoute, { params: { projectId, documentId: docId } }),
    retry: (count, err) => errorCode(err) !== "not_found" && count < 2,
  });

  if (portal.isError && errorCode(portal.error) === "not_found") return <NotShared orgSlug={orgSlug} />;
  if (doc.isPending) return <Skeleton className="h-64" />;
  if (doc.isError) {
    return (
      <Alert variant={errorCode(doc.error) === "not_found" ? "default" : "destructive"}>
        {errorCode(doc.error) === "not_found" ? "This document is not shared." : errorMessage(doc.error)}{" "}
        <Link href={`/${orgSlug}/shared/${projectId}`} className="text-primary hover:underline">
          Back to the project
        </Link>
      </Alert>
    );
  }
  return (
    <article className="grid gap-3">
      <nav aria-label="Breadcrumb" className="text-sm">
        <Link href={`/${orgSlug}/shared/${projectId}`} className="text-primary hover:underline">
          {portal.data?.project.name ?? "Shared project"}
        </Link>
      </nav>
      <h1 className="text-2xl">{doc.data.title}</h1>
      <p className="text-sm text-muted-foreground">
        Version {doc.data.version} · updated {dateFormat.format(new Date(doc.data.updated_at))}
      </p>
      {doc.data.format === "markdown" ? (
        <Markdown source={doc.data.content} />
      ) : (
        <pre className="overflow-x-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-sm">
          {doc.data.content}
        </pre>
      )}
    </article>
  );
}
