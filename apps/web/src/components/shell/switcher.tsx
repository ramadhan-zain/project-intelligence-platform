"use client";

import { listProjectsRoute, type Project, type SessionResponse } from "@pip/contracts";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronsUpDown } from "lucide-react";
import Link from "next/link";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { api } from "@/lib/api";
import { activeMemberships } from "@/lib/session";

type Membership = SessionResponse["memberships"][number];

export const orgProjectsKey = (orgId: string) => ["org", orgId, "projects"] as const;

/** The projects of the organization the caller may read (≤ 100, S-01). */
export function useOrgProjects(orgId: string | undefined) {
  return useQuery<Project[]>({
    queryKey: orgProjectsKey(orgId ?? ""),
    queryFn: async () =>
      (await api.call(listProjectsRoute, { query: { organization_id: orgId as string, limit: 100 } })).items,
    enabled: Boolean(orgId),
  });
}

/** Organization and project switcher (S-01): organizations of the caller, then projects of the current one. */
export function Switcher({
  session,
  org,
  projectId,
}: {
  session: SessionResponse;
  org: Membership["organization"];
  projectId?: string;
}) {
  const projects = useOrgProjects(org.id);
  const current = projects.data?.find((p) => p.id === projectId);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex w-full items-center gap-2 rounded-md border bg-card px-3 py-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{org.name}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {current?.name ?? "All projects"}
          </span>
        </span>
        <ChevronsUpDown aria-hidden className="size-4 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel>Organizations</DropdownMenuLabel>
        {activeMemberships(session).map((m) => (
          <DropdownMenuItem key={m.organization.id} asChild>
            <Link href={`/${m.organization.slug}`}>
              <span className="flex-1 truncate">{m.organization.name}</span>
              <span className="text-xs text-muted-foreground">{m.role}</span>
              {m.organization.id === org.id ? <Check aria-label="current" className="size-4" /> : null}
            </Link>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Projects in {org.name}</DropdownMenuLabel>
        {projects.data?.length === 0 ? (
          <DropdownMenuItem disabled>No projects you can read</DropdownMenuItem>
        ) : null}
        {projects.data?.map((p) => (
          <DropdownMenuItem key={p.id} asChild>
            <Link href={`/${org.slug}/p/${p.id}/overview`}>
              <span className="flex-1 truncate">{p.name}</span>
              <span className="text-xs text-muted-foreground">{p.status}</span>
              {p.id === projectId ? <Check aria-label="current" className="size-4" /> : null}
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
