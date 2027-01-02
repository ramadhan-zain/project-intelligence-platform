"use client";

import {
  AssignableProjectRole,
  addProjectMemberRoute,
  getProjectRoute,
  type ListResponse,
  listMembersRoute,
  listProjectMembersRoute,
  type OrganizationMember,
  PROGRESS_RULE_IDS,
  PROJECT_STATUSES,
  PROJECT_VISIBILITIES,
  type ProjectDetail,
  type ProjectMember,
  RISK_THRESHOLD_DEFAULTS,
  type RiskThresholdKey,
  removeProjectMemberRoute,
  updateProjectMemberRoute,
  updateProjectRoute,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { orgProjectsKey } from "@/components/shell/switcher";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, Td, Th } from "@/components/ui/table";
import { api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";

const ROLES = AssignableProjectRole.options;
const RULE_LABELS: Record<(typeof PROGRESS_RULE_IDS)[number], string> = {
  task_count: "Task count",
  priority_weighted: "Priority-weighted",
};
const THRESHOLDS: { id: RiskThresholdKey; field: "blocked" | "pending"; text: string }[] = [
  { id: "blocked_days", field: "blocked", text: "Blocked for more than (days)" },
  { id: "approval_pending_days", field: "pending", text: "Approval pending for more than (days)" },
];
const label = (value: string) => value.replace(/_/g, " ");

/** The project, with the caller's permissions on it (R-06). */
export function useProjectDetail(projectId: string) {
  return useQuery<ProjectDetail>({
    queryKey: [...projectKey(projectId), "detail"],
    queryFn: () => api.call(getProjectRoute, { params: { projectId } }),
  });
}

/** Tabs of S-06 / S-07. */
export function SettingsTabs({
  current,
}: {
  current: "general" | "repositories" | "documentation" | "task-trackers" | "sharing";
}) {
  const { orgSlug, projectId } = useParams<{ orgSlug: string; projectId: string }>();
  const base = `/${orgSlug}/p/${projectId}/settings`;
  const tab = (href: string, name: string, active: boolean) => (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={
        active
          ? "border-b-2 border-primary px-3 py-2 font-medium"
          : "px-3 py-2 text-muted-foreground hover:text-foreground"
      }
    >
      {name}
    </Link>
  );
  return (
    <nav aria-label="Project settings" className="flex gap-1 border-b text-sm">
      {tab(base, "General & members", current === "general")}
      {tab(`${base}/repositories`, "Repositories", current === "repositories")}
      {tab(`${base}/documentation`, "Documentation", current === "documentation")}
      {tab(`${base}/task-trackers`, "Task trackers", current === "task-trackers")}
      {tab(`${base}/sharing`, "Sharing", current === "sharing")}
    </nav>
  );
}

/** S-06: project fields, progress rule and members. Owners, admins and managers edit; others read. */
export function ProjectSettings() {
  const { projectId } = useParams<{ projectId: string }>();
  const project = useProjectDetail(projectId);

  if (project.isPending) return <Skeleton className="h-48" />;
  if (project.isError) return <Alert variant="destructive">{errorMessage(project.error)}</Alert>;
  const canManage = project.data.permissions.includes("project.manage");
  return (
    <section className="grid gap-4">
      <h1 className="text-2xl">Project settings</h1>
      <SettingsTabs current="general" />
      <GeneralCard project={project.data} canManage={canManage} />
      <MembersCard project={project.data} canManage={canManage} />
    </section>
  );
}

function GeneralCard({ project, canManage }: { project: ProjectDetail; canManage: boolean }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(() => fieldsOf(project));
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const members = useOrgMembers(project.organization_id, canManage);

  useEffect(() => setForm(fieldsOf(project)), [project]);
  const set = (key: keyof ReturnType<typeof fieldsOf>) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  async function save(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    const before = fieldsOf(project);
    const body: Record<string, unknown> = {};
    if (form.name !== before.name) body.name = form.name;
    if (form.description !== before.description) body.description = form.description || null;
    if (form.status !== before.status) body.status = form.status;
    if (form.visibility !== before.visibility) body.visibility = form.visibility;
    if (form.manager !== before.manager) body.project_manager_id = form.manager || null;
    if (form.start !== before.start) body.start_date = form.start || null;
    if (form.target !== before.target) body.target_date = form.target || null;
    if (form.rule !== before.rule) {
      body.settings = { progress_rule: form.rule === "task_count" ? null : { rule: form.rule } };
    }
    const thresholds: Partial<Record<RiskThresholdKey, number | null>> = {};
    for (const t of THRESHOLDS) {
      if (form[t.field] !== before[t.field]) thresholds[t.id] = form[t.field] ? Number(form[t.field]) : null;
    }
    if (Object.keys(thresholds).length > 0) {
      body.settings = { ...(body.settings as object | undefined), risk_thresholds: thresholds };
    }
    if (Object.keys(body).length === 0) return;
    try {
      const saved = await api.call(
        updateProjectRoute,
        { params: { projectId: project.id }, body: body as never },
        { ifMatch: project.version },
      );
      queryClient.setQueryData([...projectKey(project.id), "detail"], saved);
      await queryClient.invalidateQueries({ queryKey: orgProjectsKey(project.organization_id) });
      if (Object.keys(thresholds).length > 0) {
        // The PM overview's risks and the management view judge by the saved thresholds.
        await queryClient.invalidateQueries({ queryKey: [...projectKey(project.id), "risks"] });
        await queryClient.invalidateQueries({ queryKey: ["org", project.organization_id, "management"] });
      }
      setMessage({ ok: true, text: "Saved." });
    } catch (err) {
      setMessage({ ok: false, text: errorMessage(err) });
    }
  }

  const field = (id: string, text: string, control: React.ReactNode) => (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {text}
      </label>
      {control}
    </div>
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">General</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="grid max-w-xl gap-3">
          {message ? <Alert variant={message.ok ? "default" : "destructive"}>{message.text}</Alert> : null}
          <fieldset disabled={!canManage} className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              {field(
                "project-name",
                "Name",
                <Input
                  id="project-name"
                  value={form.name}
                  onChange={(e) => set("name")(e.target.value)}
                  required
                />,
              )}
            </div>
            <div className="sm:col-span-2">
              {field(
                "project-description",
                "Description",
                <Input
                  id="project-description"
                  value={form.description}
                  onChange={(e) => set("description")(e.target.value)}
                />,
              )}
            </div>
            {field(
              "project-status",
              "Status",
              <NativeSelect
                id="project-status"
                value={form.status}
                onChange={(e) => set("status")(e.target.value)}
              >
                {PROJECT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {label(s)}
                  </option>
                ))}
              </NativeSelect>,
            )}
            {field(
              "project-visibility",
              "Visibility",
              <NativeSelect
                id="project-visibility"
                value={form.visibility}
                onChange={(e) => set("visibility")(e.target.value)}
              >
                {PROJECT_VISIBILITIES.map((v) => (
                  <option key={v} value={v}>
                    {v === "organization" ? "Whole organization" : "Project members only"}
                  </option>
                ))}
              </NativeSelect>,
            )}
            {field(
              "project-manager",
              "Project manager",
              <NativeSelect
                id="project-manager"
                value={form.manager}
                onChange={(e) => set("manager")(e.target.value)}
              >
                <option value="">None</option>
                {project.project_manager &&
                !members.data?.some((m) => m.user.id === project.project_manager?.id) ? (
                  <option value={project.project_manager.id}>{project.project_manager.name}</option>
                ) : null}
                {(members.data ?? []).map((m) => (
                  <option key={m.user.id} value={m.user.id}>
                    {m.user.name}
                  </option>
                ))}
              </NativeSelect>,
            )}
            {field(
              "project-rule",
              "Progress rule",
              <NativeSelect id="project-rule" value={form.rule} onChange={(e) => set("rule")(e.target.value)}>
                {PROGRESS_RULE_IDS.map((r) => (
                  <option key={r} value={r}>
                    {RULE_LABELS[r]}
                  </option>
                ))}
              </NativeSelect>,
            )}
            <fieldset className="grid gap-3 sm:col-span-2 sm:grid-cols-2">
              <legend className="mb-1 text-sm font-medium">Delivery risk thresholds</legend>
              {THRESHOLDS.map((t) => (
                <div key={t.id} className="grid gap-1.5">
                  <label htmlFor={`project-${t.field}`} className="text-sm">
                    {t.text}
                  </label>
                  <Input
                    id={`project-${t.field}`}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={365}
                    step={1}
                    placeholder={String(RISK_THRESHOLD_DEFAULTS[t.id])}
                    aria-describedby={`project-${t.field}-hint`}
                    value={form[t.field]}
                    onChange={(e) => set(t.field)(e.target.value)}
                  />
                  <p id={`project-${t.field}-hint`} className="text-xs text-muted-foreground">
                    Default {RISK_THRESHOLD_DEFAULTS[t.id]}. Leave empty to use the default.
                  </p>
                </div>
              ))}
            </fieldset>
            {field(
              "project-start",
              "Start date",
              <Input
                id="project-start"
                type="date"
                value={form.start}
                onChange={(e) => set("start")(e.target.value)}
              />,
            )}
            {field(
              "project-target",
              "Target date",
              <Input
                id="project-target"
                type="date"
                value={form.target}
                onChange={(e) => set("target")(e.target.value)}
              />,
            )}
          </fieldset>
          {canManage ? (
            <div>
              <Button type="submit">Save</Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Only owners, admins and project managers edit the project.
            </p>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

function fieldsOf(p: ProjectDetail) {
  return {
    name: p.name,
    description: p.description ?? "",
    status: p.status as string,
    visibility: p.visibility as string,
    manager: p.project_manager?.id ?? "",
    start: p.start_date ?? "",
    target: p.target_date ?? "",
    rule: (p.settings.progress_rule?.rule ?? "task_count") as string,
    blocked: String(p.settings.risk_thresholds?.blocked_days ?? ""),
    pending: String(p.settings.risk_thresholds?.approval_pending_days ?? ""),
  };
}

/** Active members of the organization, for the manager and member pickers (≤ 100). */
function useOrgMembers(orgId: string, enabled: boolean) {
  return useQuery<OrganizationMember[]>({
    queryKey: ["org", orgId, "members", "active"],
    queryFn: async () =>
      (await api.call(listMembersRoute, { params: { orgId }, query: { status: ["active"], limit: 100 } }))
        .items,
    enabled,
  });
}

function MembersCard({ project, canManage }: { project: ProjectDetail; canManage: boolean }) {
  const queryClient = useQueryClient();
  const key = [...projectKey(project.id), "members"];
  const members = useQuery<ListResponse<ProjectMember>>({
    queryKey: key,
    queryFn: () =>
      api.call(listProjectMembersRoute, { params: { projectId: project.id }, query: { limit: 100 } }),
  });
  const orgMembers = useOrgMembers(project.organization_id, canManage);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<ProjectMember | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
      await refresh();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    }
  }

  const present = new Set((members.data?.items ?? []).map((m) => m.user.id));
  const candidates = (orgMembers.data ?? []).filter((m) => !present.has(m.user.id));
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-base">Members</CardTitle>
        {canManage ? (
          <Button size="sm" onClick={() => setAdding(true)}>
            Add member
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="grid gap-3">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        {members.isPending ? (
          <Skeleton className="h-24" />
        ) : members.isError ? (
          <Alert variant="destructive">Members could not be loaded.</Alert>
        ) : members.data.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">No project members yet.</p>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Member</Th>
                <Th>Role</Th>
                {canManage ? <Th className="sr-only">Actions</Th> : null}
              </tr>
            </thead>
            <tbody>
              {members.data.items.map((m) => (
                <tr key={m.id}>
                  <Td>
                    <span className="font-medium">{m.user.name}</span>
                    <span className="block text-xs text-muted-foreground">{m.user.email}</span>
                  </Td>
                  <Td>
                    {canManage && m.role !== "client" ? (
                      <NativeSelect
                        aria-label={`Role of ${m.user.name}`}
                        value={m.role}
                        onChange={(e) =>
                          run(() =>
                            api.call(updateProjectMemberRoute, {
                              params: { projectId: project.id, memberId: m.id },
                              body: { role: e.target.value as (typeof ROLES)[number] },
                            }),
                          )
                        }
                      >
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </NativeSelect>
                    ) : (
                      m.role
                    )}
                  </Td>
                  {canManage ? (
                    <Td className="text-right">
                      <Button size="sm" variant="ghost" onClick={() => setRemoving(m)}>
                        Remove
                      </Button>
                    </Td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </CardContent>
      <AddMemberDialog
        open={adding}
        onOpenChange={setAdding}
        candidates={candidates}
        onAdd={(userId, role) =>
          run(() =>
            api.call(addProjectMemberRoute, {
              params: { projectId: project.id },
              body: { user_id: userId, role },
            }),
          )
        }
      />
      <Dialog open={removing !== null} onOpenChange={(open) => (open ? null : setRemoving(null))}>
        <DialogContent
          title="Remove member"
          description={`${removing?.user.name ?? ""} loses the project role. Their past work stays in the project.`}
        >
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              onClick={async () => {
                const m = removing;
                setRemoving(null);
                if (m) {
                  await run(() =>
                    api.call(removeProjectMemberRoute, { params: { projectId: project.id, memberId: m.id } }),
                  );
                }
              }}
            >
              Remove
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function AddMemberDialog({
  open,
  onOpenChange,
  candidates,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  candidates: OrganizationMember[];
  onAdd: (userId: string, role: (typeof ROLES)[number]) => Promise<boolean>;
}) {
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState<(typeof ROLES)[number]>("developer");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!userId) return;
    if (await onAdd(userId, role)) {
      setUserId("");
      onOpenChange(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Add member"
        description="Pick a member of the organization and their project role."
      >
        <form onSubmit={submit} className="grid gap-3">
          <div className="grid gap-1.5">
            <label htmlFor="add-member-user" className="text-sm font-medium">
              Organization member
            </label>
            <NativeSelect
              id="add-member-user"
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              required
            >
              <option value="">Choose…</option>
              {candidates.map((m) => (
                <option key={m.user.id} value={m.user.id}>
                  {m.user.name} ({m.user.email})
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="add-member-role" className="text-sm font-medium">
              Role
            </label>
            <NativeSelect
              id="add-member-role"
              value={role}
              onChange={(e) => setRole(e.target.value as (typeof ROLES)[number])}
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit">Add</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
