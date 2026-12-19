"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useOrgProjects } from "@/components/shell/switcher";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { activeMemberships, useSession } from "@/lib/session";

const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 0 });

/** The organization's projects the caller may read (minimal S-05; filters and sorting come with T-072). */
export function ProjectList() {
  const { orgSlug } = useParams<{ orgSlug: string }>();
  const session = useSession();
  const org = activeMemberships(session.data).find((m) => m.organization.slug === orgSlug)?.organization;
  const projects = useOrgProjects(org?.id);

  if (projects.isPending) return <Skeleton className="h-24" />;
  if (projects.isError) return <Alert variant="destructive">Projects could not be loaded.</Alert>;
  return (
    <section className="grid gap-4">
      <h1 className="text-2xl">Projects</h1>
      {projects.data.length === 0 ? (
        <Alert>No projects yet. Owners and admins create projects in the organization settings.</Alert>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {projects.data.map((p) => (
            <li key={p.id}>
              <Link href={`/${orgSlug}/p/${p.id}/overview`} className="block focus-visible:outline-none">
                <Card className="h-full transition-colors hover:border-primary">
                  <CardHeader>
                    <CardTitle className="text-base">{p.name}</CardTitle>
                    <CardDescription>
                      {p.status} · {p.task_counts.open} open · {p.task_counts.blocked} blocked
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="text-sm text-muted-foreground">
                    {p.progress
                      ? `${percent.format(p.progress.value)} done (${p.progress.rule_name})`
                      : "No tasks yet"}
                  </CardContent>
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
