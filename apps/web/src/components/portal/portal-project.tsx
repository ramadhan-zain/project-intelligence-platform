"use client";

// Client portal (T-082, FR-6.5, AC-23, BR-014): a project another organization shares with the caller's one.
// Overview, milestones, completed deliverables, upcoming work, approvals asked of the client, change requests,
// release notes and shared documents, each only as far as the share carries it. Nothing internal is ever fetched:
// the portal routes answer from the share alone, and a revoked share answers 404 on the next request (AC-28).
// With `approval` the client also reviews and decides approvals asked of it, reads the approved requirements and
// requests changes to them (T-081, AC-24).
import {
  getPortalProjectRoute,
  listPortalDocumentsRoute,
  type PortalDocument,
  type PortalProject as PortalProjectBody,
  type PortalTask,
} from "@pip/contracts";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { type ReactNode, useState } from "react";
import {
  ApprovalDialog,
  approvalSubject,
  canApprove,
  RequestChangeForm,
  usePortalRequirements,
} from "@/components/portal/portal-approvals";
import { StatusPill } from "@/components/projects/status-pill";
import { PERMISSION_LABELS } from "@/components/sharing/project-shares";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorCode, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });
const day = (value: string | null) => (value ? dateFormat.format(new Date(value)) : null);
const label = (value: string) => value.replace(/_/g, " ");

/** The portal page's data; shared with the document view for its breadcrumb. */
export function usePortalProject(projectId: string) {
  return useQuery<PortalProjectBody>({
    queryKey: [...projectKey(projectId), "portal"],
    queryFn: () => api.call(getPortalProjectRoute, { params: { projectId } }),
    retry: (count, err) => errorCode(err) !== "not_found" && count < 2,
    refetchOnWindowFocus: true,
  });
}

/** Revoked or never shared: the same answer, so nothing is told about the project (OQ-070). */
export function NotShared({ orgSlug }: { orgSlug: string }) {
  return (
    <Alert>
      This project is not shared with your organization, or its share was revoked.{" "}
      <Link href={`/${orgSlug}`} className="text-primary hover:underline">
        Back to projects
      </Link>
    </Alert>
  );
}

export function PortalProject() {
  const { orgSlug, projectId } = useParams<{ orgSlug: string; projectId: string }>();
  const portal = usePortalProject(projectId);
  const showDocs = portal.data?.permissions.includes("document_visibility") ?? false;
  const docs = useQuery<PortalDocument[]>({
    queryKey: [...projectKey(projectId), "portal", "documents"],
    queryFn: async () => (await api.call(listPortalDocumentsRoute, { params: { projectId } })).items,
    enabled: showDocs,
  });
  const showRequirements = portal.data?.permissions.includes("approval") ?? false;
  const requirements = usePortalRequirements(projectId, showRequirements);
  const [reviewing, setReviewing] = useState<PortalProjectBody["pending_approvals"][number] | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  if (portal.isPending) return <Skeleton className="h-64" />;
  if (portal.isError) {
    return errorCode(portal.error) === "not_found" ? (
      <NotShared orgSlug={orgSlug} />
    ) : (
      <Alert variant="destructive">{errorMessage(portal.error)}</Alert>
    );
  }
  const p = portal.data;
  const showTasks = p.permissions.includes("task_visibility");
  const completedMilestones = p.milestones.filter((m) => m.status === "completed");
  const openMilestones = p.milestones.filter((m) => m.status !== "completed" && m.status !== "cancelled");
  const milestoneName = new Map(p.milestones.map((m) => [m.id, m.name]));
  const writable = canApprove(p.permissions);

  return (
    <section className="grid gap-4" aria-label="Client portal">
      <header className="grid gap-1">
        <p className="text-sm text-muted-foreground">
          Shared by {p.organization?.name ?? "another organization"}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl">{p.project.name}</h1>
          <StatusPill status={p.project.status} />
        </div>
        {p.project.description ? <p className="text-sm">{p.project.description}</p> : null}
        <p className="text-sm text-muted-foreground">
          {[
            p.project.start_date ? `Started ${day(p.project.start_date)}` : null,
            p.project.target_date ? `Target ${day(p.project.target_date)}` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          Your organization sees:
          {p.permissions.map((flag) => (
            <Badge key={flag}>{PERMISSION_LABELS[flag].name}</Badge>
          ))}
        </p>
      </header>
      {notice ? <Alert>{notice}</Alert> : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Milestones" empty="No milestones yet." count={p.milestones.length}>
          <ul className="grid gap-2">
            {p.milestones.map((m) => (
              <li key={m.id} className="flex items-start justify-between gap-3 text-sm">
                <span>
                  <span className="font-medium">{m.name}</span>
                  {m.description ? (
                    <span className="block text-muted-foreground">{m.description}</span>
                  ) : null}
                </span>
                <span className="shrink-0 text-right text-muted-foreground">
                  {label(m.status)}
                  {m.target_date ? <span className="block">{day(m.target_date)}</span> : null}
                  {m.tasks ? (
                    <span className="block">
                      {m.tasks.done} of {m.tasks.total} tasks done
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </Section>

        <Section
          title="Pending approvals"
          empty="Nothing is waiting for your approval."
          count={p.pending_approvals.length}
        >
          <ul className="grid gap-2 text-sm">
            {p.pending_approvals.map((a) => (
              <li key={a.id} className="flex items-start justify-between gap-3">
                <span>
                  <span className="font-medium">{approvalSubject(a)}</span>
                  <span className="block text-muted-foreground">Asked {day(a.created_at)}</span>
                </span>
                <Button size="sm" variant={writable ? "default" : "outline"} onClick={() => setReviewing(a)}>
                  {writable ? "Review" : "View"}
                </Button>
              </li>
            ))}
          </ul>
        </Section>

        <Section
          title="Completed deliverables"
          empty="Nothing delivered yet."
          count={completedMilestones.length + p.completed_tasks.length}
        >
          <ul className="grid gap-2 text-sm">
            {completedMilestones.map((m) => (
              <li key={m.id}>
                <span className="font-medium">{m.name}</span>{" "}
                <span className="text-muted-foreground">milestone completed</span>
              </li>
            ))}
            {p.completed_tasks.map((t) => (
              <TaskLine key={t.id} task={t} milestone={milestoneName.get(t.milestone_id ?? "")} />
            ))}
          </ul>
          {showTasks ? null : <TasksNotShared />}
        </Section>

        <Section
          title="Upcoming work"
          empty="No upcoming work planned."
          count={openMilestones.length + p.upcoming_tasks.length}
        >
          <ul className="grid gap-2 text-sm">
            {openMilestones.map((m) => (
              <li key={m.id}>
                <span className="font-medium">{m.name}</span>{" "}
                <span className="text-muted-foreground">
                  milestone{m.target_date ? `, due ${day(m.target_date)}` : ""}
                </span>
              </li>
            ))}
            {p.upcoming_tasks.map((t) => (
              <TaskLine key={t.id} task={t} milestone={milestoneName.get(t.milestone_id ?? "")} />
            ))}
          </ul>
          {showTasks ? null : <TasksNotShared />}
        </Section>

        <Section
          title="Change requests"
          empty="No change requests."
          count={p.change_requests.length}
          aside={
            writable && !requesting ? (
              <Button size="sm" variant="ghost" onClick={() => setRequesting(true)}>
                + Request a change
              </Button>
            ) : null
          }
        >
          {requesting ? (
            <RequestChangeForm
              projectId={projectId}
              onCancel={() => setRequesting(false)}
              onDone={(text) => {
                setRequesting(false);
                setNotice(text);
              }}
            />
          ) : null}
          <ul className="grid gap-2 text-sm">
            {p.change_requests.map((c) => (
              <li key={c.id}>
                <span className="font-medium">
                  {c.code} {c.title}
                </span>{" "}
                <span className="text-muted-foreground">{label(c.status)}</span>
                {c.reason ? <span className="block text-muted-foreground">{c.reason}</span> : null}
              </li>
            ))}
          </ul>
        </Section>

        {showRequirements ? (
          <Section
            title="Approved requirements"
            empty="No requirements are approved yet."
            count={requirements.data?.length ?? 0}
          >
            {requirements.isError ? (
              <Alert variant="destructive">Requirements could not be loaded.</Alert>
            ) : (
              <ul className="grid gap-2 text-sm">
                {(requirements.data ?? []).map((r) => (
                  <li key={r.id}>
                    <span className="font-mono text-xs text-muted-foreground">{r.code}</span>{" "}
                    <span className="font-medium">{r.title}</span>{" "}
                    <span className="text-muted-foreground">v{r.version}</span>
                    {r.acceptance_criteria ? (
                      <span className="block whitespace-pre-wrap text-muted-foreground">
                        {r.acceptance_criteria}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Section>
        ) : null}

        <Section title="Release notes" empty="No releases yet." count={p.releases.length}>
          <ul className="grid gap-2 text-sm">
            {p.releases.map((r) => (
              <li key={r.id}>
                <span className="font-medium font-mono">{r.tag}</span>
                {r.name && r.name !== r.tag ? ` ${r.name}` : ""}
                {r.published_at ? (
                  <span className="block text-muted-foreground">Published {day(r.published_at)}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </Section>
      </div>

      <Section
        title="Shared documents"
        empty="No documents are shared."
        count={showDocs ? (docs.data?.length ?? 0) : 0}
      >
        {!showDocs ? (
          <p className="text-sm text-muted-foreground">This share does not include documents.</p>
        ) : docs.isPending ? (
          <Skeleton className="h-12" />
        ) : docs.isError ? (
          <Alert variant="destructive">Documents could not be loaded.</Alert>
        ) : (
          <ul className="grid gap-1 text-sm">
            {docs.data.map((d) => (
              <li key={d.id}>
                <Link
                  href={`/${orgSlug}/shared/${projectId}/docs/${d.id}`}
                  className="text-primary hover:underline"
                >
                  {d.title}
                </Link>{" "}
                <span className="text-muted-foreground">
                  {label(d.type)} · updated {day(d.updated_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <ApprovalDialog
        projectId={projectId}
        approval={reviewing}
        writable={writable}
        onClose={() => setReviewing(null)}
        onDone={(text) => {
          setReviewing(null);
          setNotice(text);
        }}
      />
    </section>
  );
}

function TaskLine({ task, milestone }: { task: PortalTask; milestone?: string }) {
  return (
    <li>
      <span className="font-medium">{task.title}</span>{" "}
      <span className="text-muted-foreground">
        {[label(task.status), milestone, task.due_date ? `due ${day(task.due_date)}` : null]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </li>
  );
}

function TasksNotShared() {
  return <p className="text-xs text-muted-foreground">Task details are not part of this share.</p>;
}

function Section({
  title,
  empty,
  count,
  aside,
  children,
}: {
  title: string;
  empty: string;
  count: number;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle className="text-base">{title}</CardTitle>
        {aside}
      </CardHeader>
      <CardContent className="grid gap-2">
        {count === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : null}
        {children}
      </CardContent>
    </Card>
  );
}
