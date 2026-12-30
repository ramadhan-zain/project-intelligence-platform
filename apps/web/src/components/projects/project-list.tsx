"use client";

import { listProjectsRoute, PROJECT_STATUSES, type Project, type ProjectStatus } from "@pip/contracts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { SharedProjects } from "@/components/sharing/shared-projects";
import { orgProjectsKey } from "@/components/shell/switcher";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { activeMemberships, useSession } from "@/lib/session";
import { CreateProject } from "./create-project";

const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 0 });
const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });
const SORTS = [
  { value: "-last_activity_at", label: "Last activity" },
  { value: "name", label: "Name" },
  { value: "target_date", label: "Target date" },
] as const;

/** The organization's projects the caller may read (S-05; owners and admins create one, T-072). */
export function ProjectList() {
  const { orgSlug } = useParams<{ orgSlug: string }>();
  const session = useSession();
  const membership = activeMemberships(session.data).find((m) => m.organization.slug === orgSlug);
  const org = membership?.organization;
  const canCreate = membership?.role === "owner" || membership?.role === "admin";
  const [q, setQ] = useState("");
  /** Empty: every status but archived (the API's default). */
  const [status, setStatus] = useState("");
  const [mine, setMine] = useState(false);
  const [sort, setSort] = useState<(typeof SORTS)[number]["value"]>("-last_activity_at");
  const filters = { q: q.trim(), status, mine, sort };
  const projects = useQuery<Project[]>({
    queryKey: [...orgProjectsKey(org?.id ?? ""), "list", filters],
    queryFn: async () =>
      (
        await api.call(listProjectsRoute, {
          query: {
            organization_id: org?.id as string,
            q: filters.q || undefined,
            status: status ? [status as ProjectStatus] : undefined,
            mine: mine ? "true" : undefined,
            sort,
            limit: 50,
          },
        })
      ).items,
    enabled: Boolean(org),
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: true,
  });
  const filtered = Boolean(filters.q || status || mine);

  return (
    <section className="grid gap-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl">Projects</h1>
        {org && canCreate ? <CreateProject orgId={org.id} orgSlug={orgSlug} /> : null}
      </div>
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <Input
          aria-label="Search projects"
          placeholder="Search by name"
          className="w-56"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <NativeSelect aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All but archived</option>
          {PROJECT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.replace("_", " ")}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Sort by"
          value={sort}
          onChange={(e) => setSort(e.target.value as (typeof SORTS)[number]["value"])}
        >
          {SORTS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </NativeSelect>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
          My projects
        </label>
      </div>
      {projects.isPending ? (
        <Skeleton className="h-24" />
      ) : projects.isError ? (
        <Alert variant="destructive">Projects could not be loaded.</Alert>
      ) : filtered && projects.data.length === 0 ? (
        <Alert>No projects match.</Alert>
      ) : projects.data.length === 0 ? (
        <Alert>
          No projects yet.{canCreate ? " Create the first one." : " Owners and admins create projects."}
        </Alert>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {projects.data.map((p) => (
            <li key={p.id}>
              <Link href={`/${orgSlug}/p/${p.id}/overview`} className="block focus-visible:outline-none">
                <Card className="h-full transition-colors hover:border-primary">
                  <CardHeader>
                    <CardTitle className="text-base">{p.name}</CardTitle>
                    {p.description ? <p className="truncate text-sm">{p.description}</p> : null}
                    <CardDescription>
                      {p.status.replace("_", " ")} · {p.task_counts.open} open · {p.task_counts.blocked}{" "}
                      blocked · {p.repository_count}{" "}
                      {p.repository_count === 1 ? "repository" : "repositories"}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="grid gap-1 text-sm text-muted-foreground">
                    <span>
                      {p.progress
                        ? `${percent.format(p.progress.value)} done (${p.progress.rule_name})`
                        : "No tasks yet"}
                    </span>
                    <span>
                      {[
                        p.project_manager ? `PM ${p.project_manager.name}` : null,
                        p.target_date ? `target ${dateFormat.format(new Date(p.target_date))}` : null,
                        p.my_role ? `you: ${p.my_role}` : null,
                        `active ${dateFormat.format(new Date(p.last_activity_at))}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </CardContent>
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {org ? <SharedProjects orgId={org.id} orgSlug={orgSlug} orgName={org.name} /> : null}
    </section>
  );
}
