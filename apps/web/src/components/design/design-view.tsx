"use client";

import {
  type DesignReference,
  listDesignReferencesRoute,
  REQUIREMENT_APPROVAL_STATUSES,
} from "@pip/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { Panel } from "@/components/tasks/panel";
import { useProject } from "@/components/tasks/use-project-data";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, Td, Th } from "@/components/ui/table";
import { api } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { NewDesignReference } from "./new-design-reference";
import { progressLabel, reviewLabel } from "./shared";

type Approval = (typeof REQUIREMENT_APPROVAL_STATUSES)[number];

/**
 * Designer view (T-083, FR-6.3): outstanding design dependencies (work started before the design was approved,
 * OQ-160), the design requirements with the state of their designs (OQ-159), and every design reference with its
 * review state, implementation progress and feedback. Owners, managers and designers publish here.
 */
export function DesignView() {
  const { orgSlug, projectId } = useParams<{ orgSlug: string; projectId: string }>();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const approval = search.get("approval");
  const base = `/${orgSlug}/p/${projectId}`;
  const { can } = useProject(projectId);

  const outstanding = useQuery({
    queryKey: [...projectKey(projectId), "design-references", "outstanding"],
    queryFn: () =>
      api.call(listDesignReferencesRoute, {
        params: { projectId },
        query: { outstanding: "true", limit: 100 },
      }),
  });
  const references = useInfiniteQuery({
    queryKey: [...projectKey(projectId), "design-references", { approval }],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.call(listDesignReferencesRoute, {
        params: { projectId },
        query: { cursor: pageParam, approval_status: approval ? [approval as Approval] : undefined },
      }),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const items = references.data?.pages.flatMap((p) => p.items) ?? [];
  const total = references.data?.pages[0]?.total ?? 0;

  function setApproval(value: string) {
    const next = new URLSearchParams(search.toString());
    if (value) next.set("approval", value);
    else next.delete("approval");
    router.replace(`${pathname}${next.size > 0 ? `?${next}` : ""}`);
  }

  return (
    <section className="grid gap-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl">Design</h1>
        {can("design_reference.write") ? (
          <NewDesignReference
            projectId={projectId}
            onCreated={(r) => router.push(`${base}/design/${r.id}`)}
          />
        ) : null}
      </div>

      <Panel title="Outstanding design dependencies">
        {outstanding.isPending ? <Skeleton className="h-12" /> : null}
        {outstanding.isError ? (
          <Alert variant="destructive">Outstanding dependencies could not be loaded.</Alert>
        ) : null}
        {outstanding.data && outstanding.data.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            None: no work has started on a design that is not approved.
          </p>
        ) : null}
        {outstanding.data && outstanding.data.items.length > 0 ? (
          <ul className="grid gap-2" aria-label="Outstanding design dependencies">
            {outstanding.data.items.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
                <Link href={`${base}/design/${r.id}`} className="font-medium hover:underline">
                  {r.title}
                </Link>
                <Badge className="bg-card">{reviewLabel(r.approval_status)}</Badge>
                <span className="text-muted-foreground">
                  {r.progress.started} task{r.progress.started === 1 ? "" : "s"} started before approval
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </Panel>

      <DesignRequirements items={items} base={base} />

      <Panel
        title="Design references"
        aside={
          <NativeSelect
            aria-label="Review state"
            className="w-48"
            value={approval ?? ""}
            onChange={(e) => setApproval(e.target.value)}
          >
            <option value="">All review states</option>
            {REQUIREMENT_APPROVAL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {reviewLabel(s)}
              </option>
            ))}
          </NativeSelect>
        }
      >
        {references.isPending ? <Skeleton className="h-24" /> : null}
        {references.isError ? (
          <Alert variant="destructive">Design references could not be loaded.</Alert>
        ) : null}
        {references.data && items.length === 0 ? (
          <p className="text-sm text-muted-foreground">No design references yet.</p>
        ) : null}
        {items.length > 0 ? (
          <Table aria-label="Design references">
            <thead>
              <tr>
                <Th>Title</Th>
                <Th>For</Th>
                <Th>Review</Th>
                <Th>Implementation</Th>
                <Th>Feedback</Th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <Td>
                    <Link href={`${base}/design/${r.id}`} className="font-medium hover:underline">
                      {r.title}
                    </Link>
                  </Td>
                  <Td className="text-xs">
                    <Target reference={r} />
                  </Td>
                  <Td>
                    <Badge className="bg-card">{reviewLabel(r.approval_status)}</Badge>
                  </Td>
                  <Td className="text-xs">
                    <Progress progress={r.progress} />
                  </Td>
                  <Td className="text-xs">{r.comments}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : null}
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>
            {items.length} of {total}
          </span>
          {references.hasNextPage ? (
            <Button variant="outline" size="sm" onClick={() => references.fetchNextPage()}>
              Load more
            </Button>
          ) : null}
        </div>
      </Panel>
    </section>
  );
}

/** The requirements that have designs (OQ-159), each with how many of its designs are approved. */
function DesignRequirements({ items, base }: { items: DesignReference[]; base: string }) {
  const byRequirement = new Map<string, { code: string; title: string; total: number; approved: number }>();
  for (const r of items) {
    if (!r.requirement) continue;
    const entry = byRequirement.get(r.requirement.id) ?? { ...r.requirement, total: 0, approved: 0 };
    entry.total += 1;
    if (r.approval_status === "approved") entry.approved += 1;
    byRequirement.set(r.requirement.id, entry);
  }
  return (
    <Panel title="Design requirements">
      {byRequirement.size === 0 ? (
        <p className="text-sm text-muted-foreground">No requirement has a design reference yet.</p>
      ) : (
        <ul className="grid gap-1" aria-label="Design requirements">
          {[...byRequirement].map(([id, r]) => (
            <li key={id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-mono text-xs text-muted-foreground">{r.code}</span>
              <Link href={`${base}/requirements/${id}`} className="hover:underline">
                {r.title}
              </Link>
              <span className="text-xs text-muted-foreground">
                {r.approved} of {r.total} design{r.total === 1 ? "" : "s"} approved
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function Target({ reference: r }: { reference: DesignReference }) {
  if (!r.requirement && !r.task) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="grid gap-0.5">
      {r.requirement ? (
        <span>
          <span className="font-mono">{r.requirement.code}</span> {r.requirement.title}
        </span>
      ) : null}
      {r.task ? (
        <span>
          {r.task.external_id ? <span className="font-mono">{r.task.external_id} </span> : null}
          {r.task.title}
        </span>
      ) : null}
    </span>
  );
}

/** Done of total as a bar with the words beside it. */
export function Progress({ progress: p }: { progress: DesignReference["progress"] }) {
  const percent = p.total === 0 ? 0 : Math.round((p.done / p.total) * 100);
  return (
    <span className="flex items-center gap-2">
      {p.total > 0 ? (
        <span
          role="progressbar"
          aria-label="Implementation progress"
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-1.5 w-16 overflow-hidden rounded-full bg-muted"
        >
          <span className="block h-full bg-primary" style={{ width: `${percent}%` }} />
        </span>
      ) : null}
      <span>{progressLabel(p)}</span>
    </span>
  );
}
