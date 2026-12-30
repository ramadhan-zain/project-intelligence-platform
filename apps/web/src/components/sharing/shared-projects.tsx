"use client";

// Projects other organizations share with this one (T-082, AC-23): each opens in the client portal.
import { listSharedProjectsRoute, type SharedProject } from "@pip/contracts";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";
import { PERMISSION_LABELS } from "./project-shares";

export const sharedProjectsKey = (orgId: string) => ["organization", orgId, "shared-projects"] as const;

export function SharedProjects({
  orgId,
  orgSlug,
  orgName,
}: {
  orgId: string;
  orgSlug: string;
  orgName: string;
}) {
  const shared = useQuery<SharedProject[]>({
    queryKey: sharedProjectsKey(orgId),
    queryFn: async () => (await api.call(listSharedProjectsRoute, { params: { orgId } })).items,
    refetchOnWindowFocus: true,
  });
  if (!shared.data || shared.data.length === 0) return null;
  return (
    <section className="grid gap-3" aria-labelledby="shared-projects-heading">
      <h2 id="shared-projects-heading" className="text-lg">
        Shared with {orgName}
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {shared.data.map((s) => (
          <li key={s.share_id}>
            <Link href={`/${orgSlug}/shared/${s.project.id}`} className="block focus-visible:outline-none">
              <Card className="h-full transition-colors hover:border-primary">
                <CardHeader>
                  <CardTitle className="text-base">{s.project.name}</CardTitle>
                  <CardDescription>
                    by {s.organization.name} · {s.project.status.replace("_", " ")}
                  </CardDescription>
                  <span className="flex flex-wrap gap-1">
                    {s.permissions.map((p) => (
                      <Badge key={p}>{PERMISSION_LABELS[p].name}</Badge>
                    ))}
                  </span>
                </CardHeader>
              </Card>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
