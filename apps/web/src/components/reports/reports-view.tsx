"use client";

import { listReportsRoute, REPORT_TYPES, type Report, type ReportType } from "@pip/contracts";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCurrentOrg } from "@/components/org/use-org";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, Td, Th } from "@/components/ui/table";
import { api, errorCode } from "@/lib/api";

export const REPORT_TYPE_LABELS: Record<ReportType, string> = {
  daily_development_summary: "Daily development summary",
  milestone_report: "Milestone report",
  requirement_change_report: "Requirement change report",
  outstanding_approval_report: "Outstanding approval report",
  qa_status_report: "QA status report",
  weekly_project_summary: "Weekly project summary",
};

const dayFormat = new Intl.DateTimeFormat("en", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const day = (d: string) => dayFormat.format(new Date(`${d}T00:00:00Z`));
const period = (r: Report) =>
  r.period_start === r.period_end ? day(r.period_start) : `${day(r.period_start)} – ${day(r.period_end)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * S-15 reports across projects (FR-12.5, AC-25): the FR-12.3 reports of every project the caller sees (OQ-194),
 * newest period first (OQ-196). Each row opens the report's document (S-10). Filters live in the query string;
 * the page refreshes on focus (no organization stream).
 */
export function ReportsView() {
  const { org, session } = useCurrentOrg();
  const search = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const project = search.get("project") ?? "";
  const type = (REPORT_TYPES.find((t) => t === search.get("type")) ?? "") as ReportType | "";
  const from = DATE.test(search.get("from") ?? "") ? (search.get("from") as string) : "";
  const to = DATE.test(search.get("to") ?? "") ? (search.get("to") as string) : "";
  const filtered = Boolean(project || type || from || to);
  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(search.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    router.replace(`${pathname}${next.size > 0 ? `?${next}` : ""}`);
  };

  const reports = useInfiniteQuery({
    queryKey: ["org", org?.id ?? "", "reports", { project, type, from, to }],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.call(listReportsRoute, {
        params: { orgId: org?.id as string },
        query: {
          cursor: pageParam,
          project: project ? [project] : undefined,
          type: type ? [type] : undefined,
          from: from || undefined,
          to: to || undefined,
        },
      }),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: Boolean(org),
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: true,
  });

  if (session.isPending) return <Skeleton className="h-32" />;
  if (!org) return null;
  const first = reports.data?.pages[0];
  const items = reports.data?.pages.flatMap((p) => p.items) ?? [];
  const zones = [...new Set(items.map((r) => r.time_zone))];

  return (
    <section className="grid gap-6">
      <header className="grid gap-1">
        <h1 className="text-2xl">Reports</h1>
        <p className="text-sm text-muted-foreground">
          The reports of every project you can see, made from the project's records.
        </p>
      </header>

      {first && first.projects.length > 0 ? (
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <NativeSelect
            aria-label="Project"
            value={project}
            onChange={(e) => setParam("project", e.target.value)}
          >
            <option value="">All projects</option>
            {first.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            aria-label="Report type"
            value={type}
            onChange={(e) => setParam("type", e.target.value)}
          >
            <option value="">All report types</option>
            {REPORT_TYPES.map((t) => (
              <option key={t} value={t}>
                {REPORT_TYPE_LABELS[t]}
              </option>
            ))}
          </NativeSelect>
          <label htmlFor="reports-from" className="grid gap-1">
            <span className="text-xs text-muted-foreground">From</span>
            <Input
              id="reports-from"
              type="date"
              value={from}
              onChange={(e) => setParam("from", e.target.value)}
              className="w-40"
            />
          </label>
          <label htmlFor="reports-to" className="grid gap-1">
            <span className="text-xs text-muted-foreground">To</span>
            <Input
              id="reports-to"
              type="date"
              value={to}
              onChange={(e) => setParam("to", e.target.value)}
              className="w-40"
            />
          </label>
          {filtered ? (
            <Button variant="outline" size="sm" onClick={() => router.replace(pathname)}>
              Clear filters
            </Button>
          ) : null}
        </div>
      ) : null}

      {reports.isPending ? <Skeleton className="h-40" /> : null}
      {reports.isError ? (
        <Alert variant="destructive" className="flex items-center justify-between">
          <span>The reports could not be loaded ({errorCode(reports.error) ?? "network"}).</span>
          <Button size="sm" variant="outline" onClick={() => reports.refetch()}>
            Retry
          </Button>
        </Alert>
      ) : null}
      {first && first.projects.length === 0 ? (
        <Alert>
          No projects you can see.{" "}
          <Link href={`/${org.slug}`} className="text-primary hover:underline">
            Go to the project list
          </Link>
        </Alert>
      ) : null}
      {first && first.projects.length > 0 && items.length === 0 ? (
        <Alert>
          {filtered
            ? "No reports match these filters."
            : "No reports yet. Reports are made every day at 08:00 in the organization's time zone."}
        </Alert>
      ) : null}
      {first?.truncated ? (
        <Alert>Only the first 200 projects are read; filter by project to see others.</Alert>
      ) : null}

      {first && items.length > 0 ? (
        <>
          <p className="text-sm">
            {plural(first.total, "report")}
            {filtered ? " matching" : ""} from{" "}
            {plural(new Set(items.map((r) => r.project.id)).size, "project")}
            {first.next_cursor ? " shown so far" : ""}.
          </p>
          <Table aria-label="Reports">
            <thead>
              <tr>
                <Th>Period</Th>
                <Th>Report type</Th>
                <Th>Project</Th>
                <Th>Title</Th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <Td className="whitespace-nowrap">{period(r)}</Td>
                  <Td>{REPORT_TYPE_LABELS[r.report_type]}</Td>
                  <Td>
                    <Link href={`/${org.slug}/p/${r.project.id}/overview`} className="hover:underline">
                      {r.project.name}
                    </Link>
                  </Td>
                  <Td>
                    <Link
                      href={`/${org.slug}/p/${r.project.id}/docs/${r.id}`}
                      className="font-medium hover:underline"
                    >
                      {r.title}
                    </Link>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>Periods are dates in {zones.join(", ")}.</span>
            {reports.hasNextPage ? (
              <Button
                variant="outline"
                size="sm"
                disabled={reports.isFetchingNextPage}
                onClick={() => reports.fetchNextPage()}
              >
                Load more
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}
