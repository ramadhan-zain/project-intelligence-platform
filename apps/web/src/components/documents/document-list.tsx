"use client";

import {
  createDocumentRoute,
  type Document,
  type DocumentDetail,
  getProjectRoute,
  listDocumentsRoute,
  listRepositoriesRoute,
  type ProjectDetail,
} from "@pip/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { cn } from "@/lib/utils";
import { DocumentMarkers } from "./markers";
import { ago, DOCUMENT_CATEGORIES, DOCUMENT_ORIGINS, label } from "./shared";

/**
 * S-10 list (R-22): category rail, origin and repository filters, title search, newest first, 50 at a time.
 * Filters live in the query string. Writers create native documents from here.
 */
export function DocumentList() {
  const { orgSlug, projectId } = useParams<{ orgSlug: string; projectId: string }>();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const type = search.get("type");
  const origins = search.getAll("origin");
  const repository = search.get("repository");
  const q = search.get("q") ?? "";
  const base = `/${orgSlug}/p/${projectId}/docs`;

  const project = useQuery<ProjectDetail>({
    queryKey: [...projectKey(projectId), "detail"],
    queryFn: () => api.call(getProjectRoute, { params: { projectId } }),
  });
  const repositories = useQuery({
    queryKey: [...projectKey(projectId), "repositories"],
    queryFn: () => api.call(listRepositoriesRoute, { params: { projectId }, query: { limit: 100 } }),
  });
  const documents = useInfiniteQuery({
    queryKey: [...projectKey(projectId), "documents", { type, origins, repository, q }],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.call(listDocumentsRoute, {
        params: { projectId },
        query: {
          cursor: pageParam,
          type: type ? [type as Document["type"]] : undefined,
          origin: origins.length > 0 ? (origins as Document["origin"][]) : undefined,
          repository: repository ? [repository] : undefined,
          q: q.trim() || undefined,
        },
      }),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });

  function setParams(change: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(search.toString());
    change(next);
    router.replace(`${pathname}${next.size > 0 ? `?${next}` : ""}`);
  }
  const toggleOrigin = (origin: string) =>
    setParams((next) => {
      const current = next.getAll("origin");
      next.delete("origin");
      const updated = current.includes(origin) ? current.filter((o) => o !== origin) : [...current, origin];
      for (const o of updated) next.append("origin", o);
    });

  const items = documents.data?.pages.flatMap((p) => p.items) ?? [];
  const total = documents.data?.pages[0]?.total ?? 0;
  const canWrite = project.data?.permissions.includes("document.write") ?? false;

  return (
    <section className="grid gap-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl">Documents</h1>
        {canWrite ? <NewDocument onCreated={(doc) => router.push(`${base}/${doc.id}/edit`)} /> : null}
      </div>
      <div className="grid gap-4 md:grid-cols-[12rem_1fr]">
        <nav aria-label="Categories" className="grid content-start gap-3 text-sm">
          <div className="grid gap-0.5">
            <span className="text-xs font-medium text-muted-foreground">Category</span>
            {[null, ...DOCUMENT_CATEGORIES].map((c) => (
              <button
                key={c ?? "all"}
                type="button"
                className={cn(
                  "rounded-sm px-2 py-1 text-left hover:bg-accent",
                  type === c && "bg-accent font-medium",
                )}
                aria-pressed={type === c}
                onClick={() => setParams((next) => (c ? next.set("type", c) : next.delete("type")))}
              >
                {c ? label(c) : "All"}
              </button>
            ))}
          </div>
          <fieldset className="grid gap-1">
            <legend className="text-xs font-medium text-muted-foreground">Origin</legend>
            {DOCUMENT_ORIGINS.map((o) => (
              <label key={o} className="flex items-center gap-2">
                <input type="checkbox" checked={origins.includes(o)} onChange={() => toggleOrigin(o)} />
                {label(o)}
              </label>
            ))}
          </fieldset>
          <NativeSelect
            aria-label="Repository"
            value={repository ?? ""}
            onChange={(e) =>
              setParams((next) =>
                e.target.value ? next.set("repository", e.target.value) : next.delete("repository"),
              )
            }
          >
            <option value="">All repositories</option>
            <option value="platform">On the platform</option>
            {repositories.data?.items.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </NativeSelect>
        </nav>
        <div className="grid content-start gap-2">
          <Input
            aria-label="Search title"
            placeholder="Search title"
            defaultValue={q}
            onChange={(e) =>
              setParams((next) => (e.target.value ? next.set("q", e.target.value) : next.delete("q")))
            }
          />
          {documents.isPending ? <Skeleton className="h-24" /> : null}
          {documents.isError ? <Alert variant="destructive">Documents could not be loaded.</Alert> : null}
          {documents.data && items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No documents match.</p>
          ) : null}
          <ul className="grid gap-2" aria-label="Documents">
            {items.map((d) => (
              <li key={d.id}>
                <Link
                  href={`${base}/${d.id}`}
                  className="grid gap-1 rounded-md border bg-card p-3 hover:border-primary"
                >
                  <span className="font-medium">{d.title}</span>
                  <DocumentMarkers doc={d} />
                  <span className="text-xs text-muted-foreground">
                    {label(d.type)} · {d.updated_by?.name ?? "sync"} · {ago(d.updated_at)} · v{d.version}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>
              {items.length} of {total}
            </span>
            {documents.hasNextPage ? (
              <Button variant="outline" size="sm" onClick={() => documents.fetchNextPage()}>
                Load more
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

function NewDocument({ onCreated }: { onCreated: (doc: DocumentDetail) => void }) {
  const { projectId } = useParams<{ projectId: string }>();
  const [title, setTitle] = useState("");
  const [type, setType] = useState<Document["type"]>("custom");
  const [visibility, setVisibility] = useState<Document["visibility"]>("project");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      onCreated(
        await api.call(createDocumentRoute, { params: { projectId }, body: { title, type, visibility } }),
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button>New document</Button>
      </DialogTrigger>
      <DialogContent title="New document" description="A Markdown document on the platform.">
        <form onSubmit={submit} className="grid gap-3">
          {error ? <Alert variant="destructive">{error}</Alert> : null}
          <label htmlFor="new-doc-title" className="text-sm font-medium">
            Title
          </label>
          <Input id="new-doc-title" required value={title} onChange={(e) => setTitle(e.target.value)} />
          <label htmlFor="new-doc-type" className="text-sm font-medium">
            Category
          </label>
          <NativeSelect
            id="new-doc-type"
            value={type}
            onChange={(e) => setType(e.target.value as Document["type"])}
          >
            {DOCUMENT_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {label(c)}
              </option>
            ))}
          </NativeSelect>
          <label htmlFor="new-doc-visibility" className="text-sm font-medium">
            Visibility
          </label>
          <NativeSelect
            id="new-doc-visibility"
            value={visibility}
            onChange={(e) => setVisibility(e.target.value as Document["visibility"])}
          >
            <option value="project">project</option>
            <option value="organization">organization</option>
            <option value="shared">shared</option>
            <option value="private">private (only you)</option>
          </NativeSelect>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit">Create</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
