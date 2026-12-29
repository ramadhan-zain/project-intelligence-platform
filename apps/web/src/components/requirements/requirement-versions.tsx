"use client";

import {
  diffRequirementRoute,
  type ListResponse,
  listRequirementVersionsRoute,
  type RequirementDiff,
  type RequirementVersion,
} from "@pip/contracts";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ago } from "@/components/documents/shared";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, Td, Th } from "@/components/ui/table";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useRequirement } from "./requirement-detail";
import { label, requirementKey } from "./shared";

type Line = NonNullable<RequirementDiff["fields"]["description"]>[number];

const FIELDS = [
  ["title", "Title"],
  ["description", "Description"],
  ["acceptance_criteria", "Acceptance criteria"],
  ["priority", "Priority"],
] as const;

/**
 * Version history and diff of a requirement (T-080, FR-5.6, AC-11): every version with who made it, its approval
 * and who approved it; pick two to compare field by field (removed lines struck through with "−", added lines bold
 * with "+": not colour alone). `?from=&to=` preselects the pair.
 */
export function RequirementVersions() {
  const { orgSlug, projectId, requirementId } = useParams<{
    orgSlug: string;
    projectId: string;
    requirementId: string;
  }>();
  const search = useSearchParams();
  const requirement = useRequirement(projectId, requirementId);
  const versions = useQuery<ListResponse<RequirementVersion>>({
    queryKey: [...requirementKey(projectId, requirementId), "versions"],
    queryFn: () =>
      api.call(listRequirementVersionsRoute, { params: { requirementId }, query: { limit: 100 } }),
  });
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState<number | null>(null);

  useEffect(() => {
    const items = versions.data?.items;
    if (!items || to !== null) return;
    const wantedFrom = Number(search.get("from"));
    const wantedTo = Number(search.get("to"));
    const has = (v: number) => items.some((i) => i.version === v);
    setTo(has(wantedTo) ? wantedTo : (items[0]?.version ?? null));
    setFrom(has(wantedFrom) ? wantedFrom : (items[1]?.version ?? items[0]?.version ?? null));
  }, [versions.data, to, search]);

  const diff = useQuery<RequirementDiff>({
    queryKey: [...requirementKey(projectId, requirementId), "diff", from, to],
    queryFn: () =>
      api.call(diffRequirementRoute, {
        params: { requirementId },
        query: { from: from as number, to: to as number },
      }),
    enabled: from !== null && to !== null,
  });

  if (requirement.isPending || versions.isPending) return <Skeleton className="h-64" />;
  if (requirement.isError || versions.isError) {
    return <Alert variant="destructive">The versions could not be loaded.</Alert>;
  }
  const r = requirement.data;

  return (
    <section className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl">
          <span className="font-mono text-base text-muted-foreground">{r.code}</span> {r.title} · history
        </h1>
        <Button asChild variant="ghost" className="ml-auto">
          <Link href={`/${orgSlug}/p/${projectId}/requirements/${r.id}`}>Back to requirement</Link>
        </Button>
      </div>
      <div className="grid gap-4 lg:grid-cols-[26rem_1fr]">
        <Table aria-label="Versions">
          <thead>
            <tr>
              <Th>From</Th>
              <Th>To</Th>
              <Th>Version</Th>
              <Th>Approval · who · when</Th>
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
                  {v.version === r.version ? <span className="text-muted-foreground"> latest</span> : null}
                </Td>
                <Td className="text-xs">
                  <span className="font-medium">{label(v.approval_status)}</span>
                  {v.approved_by ? ` by ${v.approved_by.name}` : ""} · {v.changed_by?.name ?? "unknown"} ·{" "}
                  {ago(v.created_at)}
                  {v.changed_fields.length > 0 ? (
                    <span className="block text-muted-foreground">
                      {v.version === 1 ? "created" : `changed ${v.changed_fields.map(label).join(", ")}`}
                    </span>
                  ) : null}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
        <div className="grid content-start gap-4">
          <b>
            v{from} → v{to}
          </b>
          {diff.isPending && from !== null ? <Skeleton className="h-32" /> : null}
          {diff.data
            ? FIELDS.map(([field, title]) => {
                const lines = diff.data.fields[field];
                const changed = diff.data.from[field] !== diff.data.to[field];
                return (
                  <figure key={field} className="grid gap-1" aria-label={title}>
                    <figcaption className="text-xs text-muted-foreground">
                      {title} · {changed ? "changed" : "unchanged"}
                    </figcaption>
                    <DiffLines
                      lines={
                        lines ?? [
                          { op: "delete", text: String(diff.data.from[field] ?? "") },
                          { op: "insert", text: String(diff.data.to[field] ?? "") },
                        ]
                      }
                    />
                  </figure>
                );
              })
            : null}
        </div>
      </div>
    </section>
  );
}

function DiffLines({ lines }: { lines: Line[] }) {
  return (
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
  );
}
