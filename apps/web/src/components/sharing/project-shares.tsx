"use client";

// Project settings → Sharing (T-082, FR-10.3, FR-10.4, AC-27): owners, admins and the project's managers share the
// project with another organization by its slug, choose what the share carries, change it and revoke it. Every
// step is audited by the API. Revoked shares stay listed as history.
import {
  createProjectShareRoute,
  listProjectSharesRoute,
  type ProjectShare,
  revokeProjectShareRoute,
  SHARE_PERMISSIONS,
  type SharePermission,
  updateProjectShareRoute,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { SettingsTabs, useProjectDetail } from "@/components/projects/project-settings";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, Td, Th } from "@/components/ui/table";
import { api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";

/** What each flag lets the other organization do (OQ-052). */
export const PERMISSION_LABELS: Record<SharePermission, { name: string; hint: string }> = {
  read_only: {
    name: "Read only",
    hint: "No comments, approvals or change requests, whatever else is chosen",
  },
  task_visibility: { name: "Tasks", hint: "Completed and upcoming tasks with their status" },
  document_visibility: { name: "Documents", hint: "Documents whose visibility is Shared" },
  approval: { name: "Approvals", hint: "Decide approvals asked of the client and raise change requests" },
  comment: { name: "Comments", hint: "Comment on what they can see" },
};

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

export function ProjectShares() {
  const { projectId } = useParams<{ projectId: string }>();
  const project = useProjectDetail(projectId);
  const queryClient = useQueryClient();
  const key = [...projectKey(projectId), "shares"];
  const canManage = project.data?.permissions.includes("project.manage") ?? false;
  const shares = useQuery<ProjectShare[]>({
    queryKey: key,
    queryFn: async () => (await api.call(listProjectSharesRoute, { params: { projectId } })).items,
    enabled: canManage,
  });
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ProjectShare | null>(null);
  const [revoking, setRevoking] = useState<ProjectShare | null>(null);

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
      await queryClient.invalidateQueries({ queryKey: key });
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    }
  }

  if (project.isPending) return <Skeleton className="h-48" />;
  if (project.isError) return <Alert variant="destructive">{errorMessage(project.error)}</Alert>;
  return (
    <section className="grid gap-4">
      <h1 className="text-2xl">Project settings</h1>
      <SettingsTabs current="sharing" />
      {!canManage ? (
        <Alert>Only owners, admins and the project&apos;s managers share the project.</Alert>
      ) : (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-base">Shared with organizations</CardTitle>
            <Button size="sm" onClick={() => setAdding(true)}>
              Share project
            </Button>
          </CardHeader>
          <CardContent className="grid gap-3">
            <p className="text-sm text-muted-foreground">
              Members of an organization you share with see this project in their client portal: the overview,
              milestones, change requests, approvals asked of them and release notes, plus what the share
              includes. Never repository activity, internal documents or anything else of your organization.
            </p>
            {error ? <Alert variant="destructive">{error}</Alert> : null}
            {shares.isPending ? (
              <Skeleton className="h-24" />
            ) : shares.isError ? (
              <Alert variant="destructive">Shares could not be loaded.</Alert>
            ) : shares.data.length === 0 ? (
              <p className="text-sm">Not shared with any organization.</p>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Organization</Th>
                    <Th>Includes</Th>
                    <Th>Shared</Th>
                    <Th className="sr-only">Actions</Th>
                  </tr>
                </thead>
                <tbody>
                  {shares.data.map((s) => (
                    <tr key={s.id} className={s.revoked_at ? "text-muted-foreground" : undefined}>
                      <Td className="font-medium">{s.shared_with.name}</Td>
                      <Td>
                        <span className="flex flex-wrap gap-1">
                          {s.permissions.map((p) => (
                            <Badge key={p}>{PERMISSION_LABELS[p].name}</Badge>
                          ))}
                        </span>
                      </Td>
                      <Td className="text-sm">
                        {dateFormat.format(new Date(s.created_at))}
                        {s.created_by ? ` by ${s.created_by.name}` : ""}
                        {s.revoked_at ? (
                          <span className="block">
                            Revoked {dateFormat.format(new Date(s.revoked_at))}
                            {s.revoked_by ? ` by ${s.revoked_by.name}` : ""}
                          </span>
                        ) : null}
                      </Td>
                      <Td className="text-right">
                        {s.revoked_at ? null : (
                          <span className="flex justify-end gap-1">
                            <Button size="sm" variant="ghost" onClick={() => setEditing(s)}>
                              Change
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setRevoking(s)}>
                              Revoke
                            </Button>
                          </span>
                        )}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}
      <ShareDialog
        open={adding}
        onOpenChange={setAdding}
        title="Share project"
        submitLabel="Share"
        onSubmit={(slug, permissions) =>
          run(() =>
            api.call(createProjectShareRoute, {
              params: { projectId },
              body: { organization_slug: slug, permissions },
            }),
          )
        }
      />
      <ShareDialog
        key={editing?.id ?? "none"}
        open={editing !== null}
        onOpenChange={(open) => (open ? null : setEditing(null))}
        title={`Change what ${editing?.shared_with.name ?? ""} sees`}
        submitLabel="Save"
        initial={editing?.permissions}
        onSubmit={(_, permissions) => {
          const s = editing;
          if (!s) return Promise.resolve(false);
          return run(() =>
            api.call(updateProjectShareRoute, {
              params: { projectId, shareId: s.id },
              body: { permissions },
            }),
          );
        }}
      />
      <Dialog open={revoking !== null} onOpenChange={(open) => (open ? null : setRevoking(null))}>
        <DialogContent
          title="Revoke share"
          description={`Members of ${revoking?.shared_with.name ?? ""} lose access to this project on their next request.`}
        >
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              onClick={async () => {
                const s = revoking;
                setRevoking(null);
                if (s)
                  await run(() =>
                    api.call(revokeProjectShareRoute, { params: { projectId, shareId: s.id } }),
                  );
              }}
            >
              Revoke
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function ShareDialog({
  open,
  onOpenChange,
  title,
  submitLabel,
  initial,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  submitLabel: string;
  /** Editing: the share's flags, and no organization field. */
  initial?: readonly SharePermission[];
  onSubmit: (slug: string, permissions: SharePermission[]) => Promise<boolean>;
}) {
  const editing = initial !== undefined;
  const [slug, setSlug] = useState("");
  const [flags, setFlags] = useState<SharePermission[]>(initial ? [...initial] : ["task_visibility"]);
  const [problem, setProblem] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (flags.length === 0) {
      setProblem("Choose at least one thing to share.");
      return;
    }
    setProblem(null);
    if (await onSubmit(slug.trim(), flags)) {
      setSlug("");
      onOpenChange(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={title}
        description="Every share lets the organization's members see the project overview, milestones, change requests and release notes."
      >
        <form onSubmit={submit} className="grid gap-3">
          {editing ? null : (
            <div className="grid gap-1.5">
              <label htmlFor="share-org-slug" className="text-sm font-medium">
                Organization slug
              </label>
              <Input
                id="share-org-slug"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="e.g. globex"
                required
              />
              <span className="text-xs text-muted-foreground">
                The part of their address after the site name; ask them for it.
              </span>
            </div>
          )}
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">Includes</legend>
            {SHARE_PERMISSIONS.map((p) => (
              <label key={p} className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={flags.includes(p)}
                  onChange={(e) => setFlags((f) => (e.target.checked ? [...f, p] : f.filter((x) => x !== p)))}
                />
                <span>
                  {PERMISSION_LABELS[p].name}
                  <span className="block text-xs text-muted-foreground">{PERMISSION_LABELS[p].hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {problem ? <Alert variant="destructive">{problem}</Alert> : null}
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit">{submitLabel}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
