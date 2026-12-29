"use client";

import {
  createRequirementRoute,
  listRequirementsRoute,
  REQUIREMENT_STATUSES,
  type RequirementDetail,
} from "@pip/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { useProject } from "@/components/tasks/use-project-data";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, Td, Th } from "@/components/ui/table";
import { api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { approvalLabel, label } from "./shared";

type Status = (typeof REQUIREMENT_STATUSES)[number];

/**
 * Requirements of the project (T-080, FR-5.6): code, title, status, approval of the latest version and linked
 * tasks; search by code or title and filter by status in the query string. Managers create requirements here.
 */
export function RequirementList() {
  const { orgSlug, projectId } = useParams<{ orgSlug: string; projectId: string }>();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const status = search.get("status");
  const q = search.get("q") ?? "";
  const base = `/${orgSlug}/p/${projectId}/requirements`;
  const { can } = useProject(projectId);

  const requirements = useInfiniteQuery({
    queryKey: [...projectKey(projectId), "requirements", { status, q }],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.call(listRequirementsRoute, {
        params: { projectId },
        query: {
          cursor: pageParam,
          status: status ? [status as Status] : undefined,
          q: q.trim() || undefined,
        },
      }),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });

  function setParam(name: string, value: string) {
    const next = new URLSearchParams(search.toString());
    if (value) next.set(name, value);
    else next.delete(name);
    router.replace(`${pathname}${next.size > 0 ? `?${next}` : ""}`);
  }

  const items = requirements.data?.pages.flatMap((p) => p.items) ?? [];
  const total = requirements.data?.pages[0]?.total ?? 0;

  return (
    <section className="grid gap-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl">Requirements</h1>
        {can("requirement.create") ? (
          <NewRequirement onCreated={(r) => router.push(`${base}/${r.id}`)} />
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Input
          aria-label="Search code or title"
          placeholder="Search code or title"
          className="max-w-sm"
          defaultValue={q}
          onChange={(e) => setParam("q", e.target.value)}
        />
        <NativeSelect
          aria-label="Status"
          className="w-48"
          value={status ?? ""}
          onChange={(e) => setParam("status", e.target.value)}
        >
          <option value="">All statuses</option>
          {REQUIREMENT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {label(s)}
            </option>
          ))}
        </NativeSelect>
      </div>
      {requirements.isPending ? <Skeleton className="h-24" /> : null}
      {requirements.isError ? <Alert variant="destructive">Requirements could not be loaded.</Alert> : null}
      {requirements.data && items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No requirements match.</p>
      ) : null}
      {items.length > 0 ? (
        <Table aria-label="Requirements">
          <thead>
            <tr>
              <Th>Code</Th>
              <Th>Title</Th>
              <Th>Status</Th>
              <Th>Approval</Th>
              <Th>Tasks</Th>
            </tr>
          </thead>
          <tbody>
            {items.map((r) => (
              <tr key={r.id}>
                <Td className="font-mono text-xs">{r.code}</Td>
                <Td>
                  <Link href={`${base}/${r.id}`} className="font-medium hover:underline">
                    {r.title}
                  </Link>
                </Td>
                <Td>
                  <Badge className="bg-card">{label(r.status)}</Badge>
                </Td>
                <Td className="text-xs">{approvalLabel(r)}</Td>
                <Td className="text-xs">{r.linked_tasks}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>
          {items.length} of {total}
        </span>
        {requirements.hasNextPage ? (
          <Button variant="outline" size="sm" onClick={() => requirements.fetchNextPage()}>
            Load more
          </Button>
        ) : null}
      </div>
    </section>
  );
}

function NewRequirement({ onCreated }: { onCreated: (r: RequirementDetail) => void }) {
  const { projectId } = useParams<{ projectId: string }>();
  const [code, setCode] = useState("");
  const [title, setTitle] = useState("");
  const [criteria, setCriteria] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      onCreated(
        await api.call(createRequirementRoute, {
          params: { projectId },
          body: {
            code: code.trim() || undefined,
            title,
            description: "",
            acceptance_criteria: criteria,
            priority: null,
          },
        }),
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button>New requirement</Button>
      </DialogTrigger>
      <DialogContent title="New requirement" description="Version 1 starts as a draft.">
        <form onSubmit={submit} className="grid gap-3">
          {error ? <Alert variant="destructive">{error}</Alert> : null}
          <label htmlFor="new-req-code" className="text-sm font-medium">
            Code <span className="font-normal text-muted-foreground">(optional: next REQ-n)</span>
          </label>
          <Input id="new-req-code" value={code} onChange={(e) => setCode(e.target.value)} />
          <label htmlFor="new-req-title" className="text-sm font-medium">
            Title
          </label>
          <Input id="new-req-title" required value={title} onChange={(e) => setTitle(e.target.value)} />
          <label htmlFor="new-req-criteria" className="text-sm font-medium">
            Acceptance criteria
          </label>
          <textarea
            id="new-req-criteria"
            className="min-h-24 rounded-md border bg-card p-2 text-sm"
            value={criteria}
            onChange={(e) => setCriteria(e.target.value)}
          />
          <Button type="submit" className="justify-self-end">
            Create
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
