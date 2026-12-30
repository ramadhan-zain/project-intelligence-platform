"use client";

import {
  getRepositoryHealthRoute,
  type IntegrationHealthEntry,
  type ListResponse,
  listRepositoriesRoute,
  type Repository,
  type RepositoryHealth,
  registerRepositoryRoute,
  removeRepositoryRoute,
  requestSyncRoute,
  updateRepositoryRoute,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { orgProjectsKey } from "@/components/shell/switcher";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, Td, Th } from "@/components/ui/table";
import { api, errorCode, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";
import { cn } from "@/lib/utils";
import { SettingsTabs, useProjectDetail } from "./project-settings";

const timeFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });
const when = (iso: string | null) => (iso ? timeFormat.format(new Date(iso)) : "never");

/** Health as words with a tone; never colour alone. */
const HEALTH_TONE: Record<string, string> = {
  ok: "text-status-done",
  degraded: "text-status-in-review",
  down: "text-status-blocked",
};
const REASON_TEXT: Record<string, string> = {
  integration_error: "integration in error",
  last_run_failed: "last run failed",
  diagnostic_errors: "errors in the last run",
  never_synced: "never synchronized",
  stale: "no successful sync lately",
};
const SYNC_ERROR_TEXT: Record<string, string> = {
  no_integration: "No integration is connected to this repository yet; sync starts when one is (R2).",
  integration_paused: "Every integration of this repository is paused.",
  unavailable: "The sync queue is not reachable. Try again in a moment.",
};

/** S-07: the project's repositories, registration, edit and removal, and each one's integration health with a
 * full resync. */
export function Repositories() {
  const { projectId } = useParams<{ projectId: string }>();
  const project = useProjectDetail(projectId);
  const queryClient = useQueryClient();
  const key = [...projectKey(projectId), "repositories"];
  const repositories = useQuery<ListResponse<Repository>>({
    queryKey: key,
    queryFn: () => api.call(listRepositoriesRoute, { params: { projectId }, query: { limit: 100 } }),
  });
  const [registering, setRegistering] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<Repository | null>(null);
  const [removing, setRemoving] = useState<Repository | null>(null);

  if (project.isPending) return <Skeleton className="h-48" />;
  if (project.isError) return <Alert variant="destructive">{errorMessage(project.error)}</Alert>;
  const canManage = project.data.permissions.includes("project.manage");
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: key });
    await queryClient.invalidateQueries({ queryKey: orgProjectsKey(project.data.organization_id) });
  };

  return (
    <section className="grid gap-4">
      <h1 className="text-2xl">Project settings</h1>
      <SettingsTabs current="repositories" />
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="text-base">Repositories</CardTitle>
          {canManage ? (
            <Button size="sm" onClick={() => setRegistering(true)}>
              Register repository
            </Button>
          ) : null}
        </CardHeader>
        <CardContent>
          {repositories.isPending ? (
            <Skeleton className="h-24" />
          ) : repositories.isError ? (
            <Alert variant="destructive">Repositories could not be loaded.</Alert>
          ) : repositories.data.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No repositories yet.{canManage ? " Register one to start." : ""}
            </p>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Repository</Th>
                  <Th>Default branch</Th>
                  <Th>Integration</Th>
                  <Th>Last synced</Th>
                  {canManage ? <Th className="sr-only">Actions</Th> : null}
                </tr>
              </thead>
              <tbody>
                {repositories.data.items.map((r) => (
                  <tr key={r.id}>
                    <Td>
                      <a
                        href={r.url}
                        className="font-medium hover:underline"
                        rel="noreferrer"
                        target="_blank"
                      >
                        {r.external_id}
                      </a>
                      <span className="block text-xs text-muted-foreground">{r.provider}</span>
                    </Td>
                    <Td className="font-mono text-xs">{r.default_branch}</Td>
                    <Td>
                      <Badge className="bg-card">{r.integration_status}</Badge>
                      {r.integration_status === "pending" ? (
                        <span className="block text-xs text-muted-foreground">
                          Sync starts when the GitHub integration is connected.
                        </span>
                      ) : null}
                    </Td>
                    <Td>{when(r.last_synced_at)}</Td>
                    {canManage ? (
                      <Td className="text-right">
                        <div className="flex flex-wrap justify-end gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            aria-expanded={open === r.id}
                            onClick={() => setOpen(open === r.id ? null : r.id)}
                          >
                            {open === r.id ? "Hide sync status" : "Sync status"}
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setEditing(r)}>
                            Edit default branch
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setRemoving(r)}>
                            Remove
                          </Button>
                        </div>
                      </Td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardContent>
      </Card>
      {open && canManage ? (
        <SyncPanel
          repository={repositories.data?.items.find((r) => r.id === open) as Repository}
          onSynced={refresh}
        />
      ) : null}
      <RegisterDialog
        projectId={projectId}
        open={registering}
        onOpenChange={setRegistering}
        onRegistered={refresh}
      />
      {editing ? (
        <EditBranchDialog
          projectId={projectId}
          repository={editing}
          onClose={() => setEditing(null)}
          onSaved={refresh}
        />
      ) : null}
      {removing ? (
        <RemoveDialog
          projectId={projectId}
          repository={removing}
          onClose={() => setRemoving(null)}
          onRemoved={async () => {
            if (open === removing.id) setOpen(null);
            await refresh();
          }}
        />
      ) : null}
    </section>
  );
}

/** Changes the default branch with `If-Match`; the next sync reads the new branch (T-122). */
function EditBranchDialog({
  projectId,
  repository,
  onClose,
  onSaved,
}: {
  projectId: string;
  repository: Repository;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [branch, setBranch] = useState(repository.default_branch);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await api.call(
        updateRepositoryRoute,
        { params: { projectId, repositoryId: repository.id }, body: { default_branch: branch.trim() } },
        { ifMatch: repository.version },
      );
      await onSaved();
      onClose();
    } catch (err) {
      setError(
        errorCode(err) === "version_conflict"
          ? "Someone changed this repository meanwhile. Close and open it again to see the current branch."
          : errorMessage(err),
      );
    }
  }

  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent
        title="Edit default branch"
        description={`${repository.external_id}: the next sync reads this branch. Records synchronized so far stay as they are; start a full resync to read the new branch now.`}
      >
        <form onSubmit={submit} className="grid gap-3">
          {error ? <Alert variant="destructive">{error}</Alert> : null}
          <div className="grid gap-1.5">
            <label htmlFor="repo-edit-branch" className="text-sm font-medium">
              Default branch
            </label>
            <Input
              id="repo-edit-branch"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              required
            />
          </div>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit">Save</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Removal (OQ-077): synchronization stops and the repository leaves the list; synced records stay as history. */
function RemoveDialog({
  projectId,
  repository,
  onClose,
  onRemoved,
}: {
  projectId: string;
  repository: Repository;
  onClose: () => void;
  onRemoved: () => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function remove() {
    setError(null);
    setBusy(true);
    try {
      await api.call(removeRepositoryRoute, { params: { projectId, repositoryId: repository.id } });
      await onRemoved();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent
        title={`Remove ${repository.external_id}?`}
        description="Synchronization of this repository stops."
      >
        <div className="grid gap-3 text-sm">
          {error ? <Alert variant="destructive">{error}</Alert> : null}
          <p>
            Its synchronized tasks, documents, decisions, commits and pull requests stay in the project as
            read-only history; nothing is deleted. Its integrations are paused and their tokens revoked, so no
            further changes arrive from it.
          </p>
          <p className="text-muted-foreground">
            Registering the repository again later resumes from that history.
          </p>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="button" variant="destructive" onClick={remove} disabled={busy}>
              Remove repository
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function RegisterDialog({
  projectId,
  open,
  onOpenChange,
  onRegistered,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRegistered: () => Promise<void>;
}) {
  const [provider, setProvider] = useState<"github" | "gitlab">("github");
  const [externalId, setExternalId] = useState("");
  const [branch, setBranch] = useState("main");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    // Accept a pasted URL as well as the path. A GitLab URL on another host keeps the host as the stored URL.
    const raw = externalId.trim().replace(/(?:\.git|\/)$/, "");
    let name = raw;
    let url: string | undefined;
    if (/^https:\/\//i.test(raw)) {
      const parsed = new URL(raw);
      name = parsed.pathname.replace(/^\//, "");
      if (provider === "gitlab" && parsed.host.toLowerCase() !== "gitlab.com") url = raw;
    }
    try {
      await api.call(registerRepositoryRoute, {
        params: { projectId },
        body: {
          provider,
          external_id: name,
          default_branch: branch.trim() || "main",
          ...(url ? { url } : {}),
        },
      });
      await onRegistered();
      setExternalId("");
      setBranch("main");
      onOpenChange(false);
    } catch (err) {
      setError(
        errorCode(err) === "already_registered"
          ? "This repository is already registered in the organization."
          : errorMessage(err),
      );
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Register repository"
        description="A GitHub repository as owner/name, or a GitLab one as group/project, or its URL."
      >
        <form onSubmit={submit} className="grid gap-3">
          {error ? <Alert variant="destructive">{error}</Alert> : null}
          <div className="grid gap-1.5">
            <label htmlFor="repo-provider" className="text-sm font-medium">
              Provider
            </label>
            <NativeSelect
              id="repo-provider"
              value={provider}
              onChange={(e) => setProvider(e.target.value as "github" | "gitlab")}
            >
              <option value="github">GitHub</option>
              <option value="gitlab">GitLab</option>
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="repo-external-id" className="text-sm font-medium">
              Repository
            </label>
            <Input
              id="repo-external-id"
              placeholder={provider === "gitlab" ? "group/project" : "owner/name"}
              value={externalId}
              onChange={(e) => setExternalId(e.target.value)}
              required
            />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="repo-branch" className="text-sm font-medium">
              Default branch
            </label>
            <Input id="repo-branch" value={branch} onChange={(e) => setBranch(e.target.value)} required />
          </div>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit">Register</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Integration health, latest runs and diagnostics of one repository; full resync (audited by the API). */
function SyncPanel({ repository, onSynced }: { repository: Repository; onSynced: () => Promise<void> }) {
  const queryClient = useQueryClient();
  const key = ["repository", repository.id, "health"];
  const health = useQuery<RepositoryHealth>({
    queryKey: key,
    queryFn: () => api.call(getRepositoryHealthRoute, { params: { repositoryId: repository.id } }),
    // No SSE type exists for integration status (S-07): poll while the panel is open.
    refetchInterval: 30_000,
  });
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function resync() {
    setMessage(null);
    setBusy(true);
    try {
      const res = await api.call(requestSyncRoute, {
        params: { repositoryId: repository.id },
        body: { kind: "full" },
      });
      setMessage({ ok: true, text: `Full resync queued for ${res.jobs.length} integration(s).` });
      await queryClient.invalidateQueries({ queryKey: key });
      await onSynced();
    } catch (err) {
      const code = errorCode(err);
      setMessage({ ok: false, text: (code && SYNC_ERROR_TEXT[code]) || errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={`Sync status of ${repository.external_id}`}>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="text-base">Sync status · {repository.external_id}</CardTitle>
          <Button size="sm" onClick={resync} disabled={busy}>
            Full resync
          </Button>
        </CardHeader>
        <CardContent className="grid gap-4">
          {message ? <Alert variant={message.ok ? "default" : "destructive"}>{message.text}</Alert> : null}
          {health.isPending ? (
            <Skeleton className="h-24" />
          ) : health.isError ? (
            <Alert variant="destructive">{errorMessage(health.error)}</Alert>
          ) : health.data.integrations.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No integration yet. Sync starts when the GitHub integration is connected.
            </p>
          ) : (
            health.data.integrations.map((i) => <IntegrationHealthView key={i.integration_id} entry={i} />)
          )}
        </CardContent>
      </Card>
    </section>
  );
}

function IntegrationHealthView({ entry }: { entry: IntegrationHealthEntry }) {
  const latest = entry.runs[0];
  const errors = entry.runs.filter((r) => r.error).slice(0, 5);
  return (
    <div className="grid gap-3 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge className={cn("border-current bg-card", HEALTH_TONE[entry.health])}>{entry.health}</Badge>
        <span>
          {entry.adapter_type} adapter {entry.adapter_version} · {entry.sync_mode} · {entry.status}
          {entry.paused ? " · paused" : ""}
        </span>
        <span className="text-muted-foreground">last success {when(entry.last_success_at)}</span>
      </div>
      {entry.reasons.length > 0 ? (
        <p className="text-sm">Why: {entry.reasons.map((r) => REASON_TEXT[r] ?? r).join(", ")}</p>
      ) : null}
      {latest ? (
        <p className="text-sm text-muted-foreground">
          Last run: {latest.kind}, {latest.result}, {when(latest.finished_at)} ·{" "}
          {latest.diagnostic_counts.error} error(s), {latest.diagnostic_counts.warning} warning(s)
        </p>
      ) : null}
      {errors.length > 0 ? (
        <div className="grid gap-1">
          <h3 className="text-sm font-medium">Last errors</h3>
          <ul className="grid gap-1 text-sm">
            {errors.map((r) => (
              <li key={r.id}>
                <span className="text-muted-foreground">{when(r.finished_at)}</span> · {r.error}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {entry.diagnostics.length > 0 ? (
        <div className="grid gap-1">
          <h3 className="text-sm font-medium">Diagnostics of the last run</h3>
          <Table>
            <thead>
              <tr>
                <Th>Severity</Th>
                <Th>Where</Th>
                <Th>Message</Th>
              </tr>
            </thead>
            <tbody>
              {entry.diagnostics.map((d) => (
                <tr key={`${d.path}:${d.line ?? ""}:${d.code}:${d.external_id ?? ""}:${d.message}`}>
                  <Td>{d.severity}</Td>
                  <Td className="font-mono text-xs">
                    {d.path}
                    {d.line ? `:${d.line}` : ""}
                  </Td>
                  <Td>{d.message}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : null}
    </div>
  );
}
