"use client";

import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { type ReactNode, useEffect } from "react";
import { NotificationBell } from "@/components/notifications/notifications";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { activeMemberships, useRequiredSession } from "@/lib/session";
import { useProjectChanges } from "@/lib/sse";
import { cn } from "@/lib/utils";
import { LiveIndicator } from "./live-indicator";
import { Switcher, useOrgProjects } from "./switcher";
import { UserMenu } from "./user-menu";

/** Last organization opened, for the home redirect (F-1: "several → last used org"). */
export const LAST_ORG_STORAGE = "pip.lastOrg";

/** Project views; those whose screens come with later tasks are listed but not linked yet. */
const PROJECT_NAV = [
  { segment: "overview", label: "Overview", ready: true },
  { segment: "board", label: "Board", ready: true },
  { segment: "gantt", label: "Gantt", ready: true },
  { segment: "developer", label: "Developer", ready: true },
  { segment: "docs", label: "Documents", ready: true },
  { segment: "requirements", label: "Requirements", ready: true },
  { segment: "design", label: "Design", ready: true },
  { segment: "qa", label: "QA", ready: true },
  { segment: "activity", label: "Activity", ready: true },
  { segment: "settings", label: "Settings", ready: true },
] as const;

/**
 * The frame of every signed-in page (S-01): sidebar with the organization / project switcher and project views,
 * top bar with breadcrumb, the project's live state and the user menu. One EventSource per open project
 * refreshes that project's queries on every change (FR-9.13).
 */
export function AppShell({ children }: { children: ReactNode }) {
  const params = useParams<{ orgSlug: string; projectId?: string }>();
  const pathname = usePathname();
  const session = useRequiredSession();
  const membership = activeMemberships(session.data).find((m) => m.organization.slug === params.orgSlug);
  const projects = useOrgProjects(membership?.organization.id);
  const project = projects.data?.find((p) => p.id === params.projectId);
  // A project of this organization (`/p/…`), or one another organization shares with it (`/shared/…`, T-082).
  const section = params.projectId ? pathname.split("/")[2] : null;
  const inProject = section === "p";
  const inPortal = section === "shared";
  const live = useProjectChanges(membership && (inProject || inPortal) ? params.projectId : null);

  useEffect(() => {
    if (membership) window.localStorage.setItem(LAST_ORG_STORAGE, membership.organization.slug);
  }, [membership]);

  if (session.isPending || session.data === null) {
    return (
      <div className="p-6">
        <Skeleton className="h-8 w-64" />
      </div>
    );
  }
  if (session.isError || !session.data) {
    return (
      <div className="p-6">
        <Alert variant="destructive">The platform is not reachable. Reload to try again.</Alert>
      </div>
    );
  }
  if (!membership) {
    return (
      <main className="mx-auto max-w-md p-6">
        <Alert>
          You are not a member of this organization, or it does not exist.{" "}
          <Link href="/" className="text-primary hover:underline">
            Go to your organizations
          </Link>
        </Alert>
      </main>
    );
  }

  const org = membership.organization;
  const projectBase = inProject ? `/${org.slug}/p/${params.projectId}` : null;
  return (
    <div className="flex min-h-screen">
      <aside className="flex w-60 shrink-0 flex-col gap-4 border-r bg-muted/40 p-3">
        <Switcher session={session.data} org={org} projectId={params.projectId} />
        <nav aria-label="Organization" className="grid gap-0.5 text-sm">
          <NavLink href={`/${org.slug}`} active={pathname === `/${org.slug}`}>
            Projects
          </NavLink>
          <NavLink href={`/${org.slug}/management`} active={pathname.startsWith(`/${org.slug}/management`)}>
            Management
          </NavLink>
          <NavLink href={`/${org.slug}/reports`} active={pathname.startsWith(`/${org.slug}/reports`)}>
            Reports
          </NavLink>
          {membership.role === "owner" || membership.role === "admin" ? (
            <NavLink href={`/${org.slug}/settings`} active={pathname.startsWith(`/${org.slug}/settings`)}>
              Settings &amp; members
            </NavLink>
          ) : null}
        </nav>
        {projectBase ? (
          <nav aria-label="Project" className="grid gap-0.5 text-sm">
            <span className="px-2 text-xs font-medium text-muted-foreground">
              {project?.name ?? "Project"}
            </span>
            {PROJECT_NAV.map((item) =>
              item.ready ? (
                <NavLink
                  key={item.segment}
                  href={`${projectBase}/${item.segment}`}
                  active={pathname.startsWith(`${projectBase}/${item.segment}`)}
                >
                  {item.label}
                </NavLink>
              ) : (
                <span key={item.segment} className="px-2 py-1.5 text-muted-foreground/70" aria-disabled>
                  {item.label}
                </span>
              ),
            )}
          </nav>
        ) : null}
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 items-center gap-3 border-b px-4">
          <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
            <Link href={`/${org.slug}`} className="truncate text-muted-foreground hover:text-foreground">
              {org.name}
            </Link>
            {project ? (
              <>
                <span aria-hidden className="text-muted-foreground">
                  /
                </span>
                <span className="truncate font-medium">{project.name}</span>
              </>
            ) : inPortal ? (
              <>
                <span aria-hidden className="text-muted-foreground">
                  /
                </span>
                <span className="truncate font-medium">Shared project</span>
              </>
            ) : null}
          </nav>
          {projectBase || inPortal ? <LiveIndicator state={live} /> : null}
          <NotificationBell orgId={org.id} orgSlug={org.slug} />
          <UserMenu user={session.data.user} />
        </header>
        <main className="mx-auto w-full max-w-[1280px] flex-1 p-6">{children}</main>
      </div>
    </div>
  );
}

function NavLink({ href, active, children }: { href: string; active: boolean; children: ReactNode }) {
  return (
    <Button
      asChild
      variant="ghost"
      size="sm"
      className={cn("justify-start font-normal", active && "bg-accent font-medium")}
    >
      <Link href={href} aria-current={active ? "page" : undefined}>
        {children}
      </Link>
    </Button>
  );
}
