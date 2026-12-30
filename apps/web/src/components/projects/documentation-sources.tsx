"use client";

// Project settings → Documentation (T-125, FR-11.7; OQ-175): owners, admins and the project's managers list the
// project's Notion sources with their status, last read and last error, add one (its token written once, never shown
// again) and remove one, whose documents stay. The worker reads every source every 15 minutes.
import {
  createDocumentationSourceRoute,
  type DocumentationSource,
  listDocumentationSourcesRoute,
  removeDocumentationSourceRoute,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, Td, Th } from "@/components/ui/table";
import { api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { SettingsTabs, useProjectDetail } from "./project-settings";

const timeFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

const STATUS: Record<DocumentationSource["status"], { name: string; className: string }> = {
  pending: { name: "Not read yet", className: "text-muted-foreground" },
  active: { name: "Reading", className: "border-green-600/40 text-green-700 dark:text-green-400" },
  error: { name: "Error", className: "border-destructive/50 text-destructive" },
};

/** A Notion id from an id or a pasted page URL: its last 32 hex digits, dashed or not. */
export function notionIdOf(text: string): string | null {
  const matches = text.match(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/gi);
  const last = matches?.at(-1);
  return last ? last.replace(/-/g, "").toLowerCase() : null;
}

/** One id per line; the lines that hold no id. */
function idsOf(text: string): { ids: string[]; bad: string[] } {
  const ids: string[] = [];
  const bad: string[] = [];
  for (const line of text.split("\n").map((l) => l.trim())) {
    if (!line) continue;
    const id = notionIdOf(line);
    if (id) ids.push(id);
    else bad.push(line);
  }
  return { ids: [...new Set(ids)], bad };
}

/** `<page or database id or URL> <category>` per line. */
function categoriesOf(text: string): { categories: Record<string, string>; bad: string[] } {
  const categories: Record<string, string> = {};
  const bad: string[] = [];
  for (const line of text.split("\n").map((l) => l.trim())) {
    if (!line) continue;
    const parts = line.split(/\s+/);
    const category = parts.length > 1 ? (parts.at(-1) as string) : "";
    const id = notionIdOf(parts.slice(0, -1).join(" "));
    if (id && category) categories[id] = category;
    else bad.push(line);
  }
  return { categories, bad };
}

export function DocumentationSources() {
  const { projectId } = useParams<{ projectId: string }>();
  const project = useProjectDetail(projectId);
  const queryClient = useQueryClient();
  const key = [...projectKey(projectId), "documentation-sources"];
  const canManage = project.data?.permissions.includes("project.manage") ?? false;
  const sources = useQuery<DocumentationSource[]>({
    queryKey: key,
    queryFn: async () => (await api.call(listDocumentationSourcesRoute, { params: { projectId } })).items,
    enabled: canManage,
  });
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<DocumentationSource | null>(null);

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
      await queryClient.invalidateQueries({ queryKey: key });
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    }
  }

  if (project.isPending) return <Skeleton className="h-48" />;
  if (project.isError) return <Alert variant="destructive">{errorMessage(project.error)}</Alert>;
  return (
    <section className="grid gap-4">
      <h1 className="text-2xl">Project settings</h1>
      <SettingsTabs current="documentation" />
      {!canManage ? (
        <Alert>Only owners, admins and the project&apos;s managers manage documentation sources.</Alert>
      ) : (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-base">Notion sources</CardTitle>
            <Button size="sm" onClick={() => setAdding(true)}>
              Add source
            </Button>
          </CardHeader>
          <CardContent className="grid gap-3">
            <p className="text-sm text-muted-foreground">
              The pages you name, with their child pages, and every page of the databases you name become
              documents of this project, read every 15 minutes. They are owned by Notion: edit them there.
            </p>
            {error ? <Alert variant="destructive">{error}</Alert> : null}
            {sources.isPending ? (
              <Skeleton className="h-24" />
            ) : sources.isError ? (
              <Alert variant="destructive">Sources could not be loaded.</Alert>
            ) : sources.data.length === 0 ? (
              <p className="text-sm">No documentation sources yet.</p>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Source</Th>
                    <Th>Reads</Th>
                    <Th>Status</Th>
                    <Th>Last read</Th>
                    <Th className="sr-only">Actions</Th>
                  </tr>
                </thead>
                <tbody>
                  {sources.data.map((s) => (
                    <tr key={s.id}>
                      <Td className="font-medium">{s.name}</Td>
                      <Td className="text-sm">
                        {count(s.configuration.pages.length, "page")}
                        {", "}
                        {count(s.configuration.databases.length, "database")}
                      </Td>
                      <Td>
                        <Badge className={STATUS[s.status].className}>{STATUS[s.status].name}</Badge>
                        {s.last_error ? (
                          <span className="mt-1 block text-xs text-destructive">{s.last_error}</span>
                        ) : null}
                      </Td>
                      <Td className="text-sm">
                        {s.last_synced_at ? timeFormat.format(new Date(s.last_synced_at)) : "Never"}
                      </Td>
                      <Td className="text-right">
                        <Button size="sm" variant="ghost" onClick={() => setRemoving(s)}>
                          Remove
                        </Button>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}
      <AddSourceDialog
        open={adding}
        onOpenChange={setAdding}
        onAdd={(body) => run(() => api.call(createDocumentationSourceRoute, { params: { projectId }, body }))}
      />
      <Dialog open={removing !== null} onOpenChange={(open) => (open ? null : setRemoving(null))}>
        <DialogContent
          title={`Remove ${removing?.name ?? ""}?`}
          description="Its pages are no longer read. The documents it made stay in the project as they are now."
        >
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              onClick={async () => {
                const s = removing;
                setRemoving(null);
                if (s) {
                  await run(() =>
                    api.call(removeDocumentationSourceRoute, { params: { projectId, sourceId: s.id } }),
                  );
                }
              }}
            >
              Remove source
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

type NewSource = {
  provider: "notion";
  name: string;
  token: string;
  pages: string[];
  databases: string[];
  categories: Record<string, string>;
};

function AddSourceDialog({
  open,
  onOpenChange,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (body: NewSource) => Promise<boolean>;
}) {
  const empty = { name: "", token: "", pages: "", databases: "", categories: "" };
  const [form, setForm] = useState(empty);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (field: keyof typeof empty) => (value: string) => setForm((f) => ({ ...f, [field]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setProblem(null);
    const pages = idsOf(form.pages);
    const databases = idsOf(form.databases);
    const categories = categoriesOf(form.categories);
    const bad = [...pages.bad, ...databases.bad];
    if (bad.length > 0) return setProblem(`Not a Notion page or database: ${bad.join(", ")}`);
    if (categories.bad.length > 0) {
      return setProblem(
        `Write each category as an id, a space, then the category: ${categories.bad.join(", ")}`,
      );
    }
    if (pages.ids.length + databases.ids.length === 0)
      return setProblem("Name at least one page or database.");
    const added = await onAdd({
      provider: "notion",
      name: form.name.trim(),
      token: form.token.trim(),
      pages: pages.ids,
      databases: databases.ids,
      categories: categories.categories,
    });
    if (added) {
      setForm(empty);
      onOpenChange(false);
    }
  }

  const field = (id: string, text: string, hint: string | null, control: React.ReactNode) => (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {text}
      </label>
      {control}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
  const area = (id: string, value: string, onChange: (v: string) => void, placeholder: string) => (
    <textarea
      id={id}
      aria-describedby={`${id}-hint`}
      className="min-h-16 rounded-md border bg-card p-2 font-mono text-xs"
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setProblem(null);
        onOpenChange(next);
      }}
    >
      <DialogContent
        className="max-h-[90vh] max-w-lg overflow-y-auto"
        title="Add Notion source"
        description="Share the pages and databases with a Notion internal integration first, then paste its token."
      >
        <form onSubmit={submit} className="grid gap-3">
          {problem ? <Alert variant="destructive">{problem}</Alert> : null}
          {field(
            "source-name",
            "Name",
            null,
            <Input
              id="source-name"
              value={form.name}
              onChange={(e) => set("name")(e.target.value)}
              maxLength={100}
              required
            />,
          )}
          {field(
            "source-token",
            "Integration token",
            "Stored encrypted. It is never shown again.",
            <Input
              id="source-token"
              type="password"
              autoComplete="off"
              aria-describedby="source-token-hint"
              value={form.token}
              onChange={(e) => set("token")(e.target.value)}
              maxLength={500}
              required
            />,
          )}
          {field(
            "source-pages",
            "Pages",
            "One page link or id per line. Child pages are read too.",
            area("source-pages", form.pages, set("pages"), "https://www.notion.so/Handbook-…"),
          )}
          {field(
            "source-databases",
            "Databases",
            "One database link or id per line. Every page in it is read.",
            area("source-databases", form.databases, set("databases"), "https://www.notion.so/…?v=…"),
          )}
          {field(
            "source-categories",
            "Categories",
            "Optional. Per line, a page or database id, a space, then a category (architecture, requirements, …) for the pages under it.",
            area("source-categories", form.categories, set("categories"), "<page id> architecture"),
          )}
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit">Add source</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
