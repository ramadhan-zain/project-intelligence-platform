"use client";

import {
  createApiTokenRoute,
  getContextActivityRoute,
  getContextDecisionsRoute,
  getContextOverviewRoute,
  getContextRequirementsRoute,
  type IssuedApiToken,
  listDocumentsRoute,
  listTaskLinksRoute,
  listTasksRoute,
  type Task,
} from "@pip/contracts";
import { useQueries, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { StatusPill } from "@/components/projects/status-pill";
import { AgentBadge, BlockedMarker, SourceBadge } from "@/components/tasks/markers";
import { formatDate, label } from "@/components/tasks/shared";
import { TaskSheet, useSheetHref } from "@/components/tasks/task-sheet";
import { useProject } from "@/components/tasks/use-project-data";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorCode, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";

/** Open work: what a developer has on their plate. */
const OPEN_STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked"] as const;

/**
 * Developer view (FR-6.1, T-076): the caller's assigned tasks with their pull requests and delivery state, the
 * project's technical context (repositories), architecture documents, recent development activity, related
 * requirements, technical decisions, and "Connect Claude Code": a token for AI context retrieval over MCP, with the
 * config shown once. The context sections read the same REST context routes as the MCP tools (T-066), so what the
 * page shows is what an agent gets. Queries sit under the project's key, so the project stream refreshes them.
 */
export function DeveloperView() {
  const { orgSlug, projectId } = useParams<{ orgSlug: string; projectId: string }>();
  const base = `/${orgSlug}/p/${projectId}`;
  const sheetHref = useSheetHref();
  const key = projectKey(projectId);

  const mine = useQuery({
    queryKey: [...key, "tasks", "developer", "mine"],
    queryFn: () =>
      api.call(listTasksRoute, {
        params: { projectId },
        query: { assignee: ["me"], status: [...OPEN_STATUSES], sort: "-updated_at", limit: 20 },
      }),
  });
  const overview = useQuery({
    queryKey: [...key, "context", "overview"],
    queryFn: () => api.call(getContextOverviewRoute, { params: { projectId } }),
  });
  const architecture = useQuery({
    queryKey: [...key, "documents", "architecture"],
    queryFn: () =>
      api.call(listDocumentsRoute, {
        params: { projectId },
        query: { type: ["architecture", "agent_instructions", "development_notes"], limit: 20 },
      }),
  });
  const activity = useQuery({
    queryKey: [...key, "context", "activity"],
    queryFn: () => api.call(getContextActivityRoute, { params: { projectId }, query: { limit: 10 } }),
  });
  const requirements = useQuery({
    queryKey: [...key, "context", "requirements"],
    queryFn: () => api.call(getContextRequirementsRoute, { params: { projectId }, query: { limit: 10 } }),
  });
  const decisions = useQuery({
    queryKey: [...key, "context", "decisions"],
    queryFn: () => api.call(getContextDecisionsRoute, { params: { projectId }, query: { limit: 10 } }),
  });

  return (
    <section className="grid gap-6">
      <header className="grid gap-1">
        <h1 className="text-2xl">Developer</h1>
        <p className="text-sm text-muted-foreground">
          Your work and the project&apos;s technical context: the same records an agent reads over MCP.
        </p>
      </header>
      <div className="grid gap-6 lg:grid-cols-[1fr_24rem]">
        <div className="grid content-start gap-6">
          <Section title="My tasks" query={mine}>
            {mine.data && mine.data.items.length === 0 ? (
              <Empty>
                No open tasks assigned to you.{" "}
                <Link href={`${base}/board`} className="text-primary hover:underline">
                  Open the board
                </Link>
              </Empty>
            ) : null}
            <MyTasks tasks={mine.data?.items ?? []} sheetHref={sheetHref} />
          </Section>

          <Section title="Recent development activity" query={activity}>
            {activity.data && activity.data.items.length === 0 ? (
              <Empty>No pushes, commits or pull requests yet.</Empty>
            ) : null}
            <ul className="grid gap-1.5">
              {activity.data?.items.map((a) => (
                <li key={a.id} className="flex flex-wrap items-baseline gap-2">
                  <span className="text-xs text-muted-foreground">
                    {new Date(a.occurred_at).toLocaleString("en", {
                      day: "numeric",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                  <span className="font-mono text-xs">{a.event_type}</span>
                  <span className="min-w-0 truncate">{a.title ?? a.entity}</span>
                  {a.repository ? (
                    <span className="text-xs text-muted-foreground">⎇ {a.repository}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </Section>

          <Section title="Architecture documents" query={architecture}>
            {architecture.data && architecture.data.items.length === 0 ? (
              <Empty>No architecture, agent instruction or development note documents yet.</Empty>
            ) : null}
            <ul className="grid gap-1.5">
              {architecture.data?.items.map((d) => (
                <li key={d.id} className="flex flex-wrap items-baseline gap-2">
                  <Link href={`${base}/docs/${d.id}`} className="font-medium hover:underline">
                    {d.title}
                  </Link>
                  <span className="text-xs text-muted-foreground">{label(d.type)}</span>
                  {d.repository ? (
                    <span className="text-xs text-muted-foreground">
                      ⎇ {d.repository.name}
                      {d.source_path ? ` · ${d.source_path}` : ""}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </Section>

          <Section title="Technical decisions" query={decisions}>
            {decisions.data && decisions.data.items.length === 0 ? (
              <Empty>No technical decisions yet.</Empty>
            ) : null}
            <ul className="grid gap-2">
              {decisions.data?.items.map((d) => (
                <li key={d.id} className="grid gap-0.5">
                  <span className="flex flex-wrap items-baseline gap-2">
                    {d.external_id ? <span className="font-mono text-xs">{d.external_id}</span> : null}
                    {d.document_id ? (
                      <Link href={`${base}/docs/${d.document_id}`} className="font-medium hover:underline">
                        {d.title}
                      </Link>
                    ) : (
                      <span className="font-medium">{d.title}</span>
                    )}
                    {d.superseded ? <span className="text-xs text-muted-foreground">superseded</span> : null}
                  </span>
                  <span className="text-xs text-muted-foreground">{d.decision_excerpt}</span>
                </li>
              ))}
            </ul>
          </Section>
        </div>

        <div className="grid content-start gap-6">
          <ConnectAgent />

          <Section title="Technical context" query={overview}>
            {overview.data ? (
              <div className="grid gap-2">
                <p className="text-sm">
                  {overview.data.project.description_excerpt ?? "No project description."}
                </p>
                <h3 className="text-xs text-muted-foreground">Repositories</h3>
                {overview.data.repositories.items.length === 0 ? (
                  <Empty>
                    No repositories.{" "}
                    <Link href={`${base}/settings/repositories`} className="text-primary hover:underline">
                      Register one
                    </Link>
                  </Empty>
                ) : (
                  <ul className="grid gap-1">
                    {overview.data.repositories.items.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-baseline gap-2">
                        <span className="font-medium">{r.full_name}</span>
                        <span className="font-mono text-xs text-muted-foreground">{r.default_branch}</span>
                        <span className="text-xs text-muted-foreground">{r.integration_status}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </Section>

          <Section title="Related requirements" query={requirements}>
            {requirements.data && requirements.data.items.length === 0 ? (
              <Empty>No requirements on this project yet.</Empty>
            ) : null}
            <ul className="grid gap-1.5">
              {requirements.data?.items.map((r) => (
                <li key={r.id} className="flex flex-wrap items-baseline gap-2">
                  <span className="font-mono text-xs">{r.code}</span>
                  <span className="font-medium">{r.title}</span>
                  <span className="text-xs text-muted-foreground">
                    {label(r.status)} · {label(r.approval_status)}
                  </span>
                </li>
              ))}
            </ul>
          </Section>
        </div>
      </div>
      <TaskSheet />
    </section>
  );
}

function Section({
  title,
  query,
  children,
}: {
  title: string;
  query: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown };
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="grid content-start gap-2 rounded-md border bg-card p-4 text-sm">
      <h2 className="font-medium">{title}</h2>
      {query.isPending ? <Skeleton className="h-12" /> : null}
      {query.isError ? (
        <p className="text-destructive">
          {errorCode(query.error) === "forbidden"
            ? "Your project role does not reach this."
            : `Could not be loaded (${errorCode(query.error) ?? "network"}).`}{" "}
          <button type="button" className="underline" onClick={() => query.refetch()}>
            Retry
          </button>
        </p>
      ) : null}
      {query.isPending || query.isError ? null : children}
    </section>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground">{children}</p>;

/** The caller's open tasks, each with its pull requests and delivery stage (FR-4.9). */
function MyTasks({ tasks, sheetHref }: { tasks: Task[]; sheetHref: (id: string) => string }) {
  const links = useQueries({
    queries: tasks.map((t) => ({
      queryKey: ["project", t.project_id, "task", t.id, "links"],
      queryFn: () => api.call(listTaskLinksRoute, { params: { taskId: t.id } }),
    })),
  });
  return (
    <ul aria-label="My tasks" className="grid gap-2">
      {tasks.map((t, i) => {
        const git = links[i]?.data;
        const prs = git?.links.filter((l) => l.type === "pull_request") ?? [];
        return (
          <li key={t.id} className="grid gap-1 border-b pb-2 last:border-b-0">
            <span className="flex flex-wrap items-center gap-2">
              <StatusPill status={t.status} />
              <Link href={sheetHref(t.id)} className="font-medium hover:underline">
                {t.title}
              </Link>
              {t.external_id ? (
                <span className="font-mono text-xs text-muted-foreground">{t.external_id}</span>
              ) : null}
              <SourceBadge task={t} />
              <AgentBadge agent={t.agent} />
              <BlockedMarker task={t} />
              {t.due_date ? (
                <span className="ml-auto text-xs text-muted-foreground">due {formatDate(t.due_date)}</span>
              ) : null}
            </span>
            <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {git ? <span>delivery: {label(git.delivery.stage)}</span> : null}
              {prs.length === 0 && git ? <span>no pull request</span> : null}
              {prs.map((pr) => (
                <span key={pr.id} className="inline-flex items-center gap-1">
                  {pr.url ? (
                    <a
                      href={pr.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-primary hover:underline"
                    >
                      {pr.ref} {pr.title}
                    </a>
                  ) : (
                    <span>
                      {pr.ref} {pr.title}
                    </span>
                  )}
                  <span className="rounded-sm bg-muted px-1">{pr.status ?? "unknown"}</span>
                </span>
              ))}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * "Connect Claude Code" (FR-6.1 AI context retrieval, FR-8.5): creates a personal API token for this organization
 * and shows it once with the MCP config (docs/integrations/mcp.md); leaving the page forgets it.
 */
function ConnectAgent() {
  const { projectId } = useParams<{ projectId: string }>();
  const { project } = useProject(projectId);
  const [name, setName] = useState("Claude Code");
  const [write, setWrite] = useState(false);
  const [issued, setIssued] = useState<IssuedApiToken | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const orgId = project.data?.organization_id;
  const mcpUrl = `${origin}/mcp`;

  async function create() {
    if (!orgId) return;
    setBusy(true);
    setProblem(null);
    try {
      setIssued(
        await api.call(createApiTokenRoute, {
          body: { organization_id: orgId, name, scopes: write ? ["read", "write"] : ["read"] },
        }),
      );
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const command = `claude mcp add --transport http --scope project pip ${mcpUrl} \\\n  --header 'Authorization: Bearer \${PIP_MCP_TOKEN}'`;
  const json = JSON.stringify(
    {
      mcpServers: {
        // The shell variable, not the token: `.mcp.json` may be committed (docs/integrations/mcp.md).
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal `${PIP_MCP_TOKEN}` for Claude Code to expand
        pip: { type: "http", url: mcpUrl, headers: { Authorization: "Bearer ${PIP_MCP_TOKEN}" } },
      },
    },
    null,
    2,
  );

  return (
    <section aria-label="Connect Claude Code" className="grid gap-2 rounded-md border bg-card p-4 text-sm">
      <h2 className="font-medium">Connect Claude Code</h2>
      <p className="text-muted-foreground">
        Give an agent this project&apos;s context over MCP: tasks, requirements, documents, decisions and Git
        activity, each with where it came from. The token reaches what you can see in this organization.
      </p>
      {issued ? (
        <div className="grid gap-2">
          <Alert role="status">
            Copy the token now: it is shown once and never again. Revoke it with{" "}
            <code className="font-mono">DELETE /api/tokens/{issued.id}</code>.
          </Alert>
          <label htmlFor="agent-token" className="text-xs text-muted-foreground">
            1. Export the token in your shell
          </label>
          <Input
            id="agent-token"
            readOnly
            className="font-mono text-xs"
            value={`export PIP_MCP_TOKEN=${issued.token}`}
          />
          <span className="text-xs text-muted-foreground">2. Add the server</span>
          <pre className="overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs">{command}</pre>
          <span className="text-xs text-muted-foreground">or this .mcp.json</span>
          <pre className="overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs">{json}</pre>
          <p className="text-xs text-muted-foreground">
            Then <code className="font-mono">claude mcp list</code> shows{" "}
            <code className="font-mono">pip</code> connected. Scopes: {issued.scopes.join(", ")}.
          </p>
          <Button size="sm" variant="ghost" className="justify-self-start" onClick={() => setIssued(null)}>
            Done
          </Button>
        </div>
      ) : (
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <label htmlFor="agent-token-name" className="text-xs text-muted-foreground">
            Token name
          </label>
          <Input id="agent-token-name" value={name} onChange={(e) => setName(e.target.value)} required />
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} />
            Also let the agent report back (write: status, notes, summaries; marked agent-generated)
          </label>
          {problem ? <p className="text-destructive">{problem}</p> : null}
          <Button type="submit" size="sm" className="justify-self-start" disabled={busy || !orgId}>
            Create token
          </Button>
        </form>
      )}
    </section>
  );
}
