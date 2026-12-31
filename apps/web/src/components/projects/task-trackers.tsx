"use client";

// Project settings → Task trackers (T-127, FR-13.1; OQ-188, OQ-189): owners, admins and the project's managers see
// whether the project's Linear and Jira credentials are set, with Jira's site and email and when they changed; set or
// replace them (the token written once, never shown again); remove them, after which the tasks already read stay and
// the next sync reports the credentials missing. They also set the webhook signing secret (T-128) that lets a change
// at the tracker queue a sync at once.
import {
  listTaskTrackersRoute,
  removeTaskTrackerRoute,
  removeTaskTrackerWebhookRoute,
  setTaskTrackerRoute,
  setTaskTrackerWebhookRoute,
  type TaskTracker,
  type TaskTrackerProvider,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { type FormEvent, type ReactNode, useState } from "react";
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
import { SettingsTabs, useProjectDetail } from "./project-settings";

const timeFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

const PROVIDERS: { provider: TaskTrackerProvider; name: string }[] = [
  { provider: "linear", name: "Linear" },
  { provider: "jira", name: "Jira" },
];
const nameOf = (provider: TaskTrackerProvider) => (provider === "linear" ? "Linear" : "Jira");

const SET = "border-green-600/40 text-green-700 dark:text-green-400";

export function TaskTrackers() {
  const { projectId } = useParams<{ projectId: string }>();
  const project = useProjectDetail(projectId);
  const queryClient = useQueryClient();
  const key = [...projectKey(projectId), "task-trackers"];
  const canManage = project.data?.permissions.includes("project.manage") ?? false;
  const trackers = useQuery<TaskTracker[]>({
    queryKey: key,
    queryFn: async () => (await api.call(listTaskTrackersRoute, { params: { projectId } })).items,
    enabled: canManage,
  });
  const [error, setError] = useState<string | null>(null);
  const [setting, setSetting] = useState<TaskTrackerProvider | null>(null);
  const [hooking, setHooking] = useState<TaskTrackerProvider | null>(null);
  const [removing, setRemoving] = useState<TaskTrackerProvider | null>(null);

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
  const byProvider = new Map((trackers.data ?? []).map((t) => [t.provider, t]));
  return (
    <section className="grid gap-4">
      <h1 className="text-2xl">Project settings</h1>
      <SettingsTabs current="task-trackers" />
      {!canManage ? (
        <Alert>Only owners, admins and the project&apos;s managers manage task trackers.</Alert>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Task trackers</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3">
            <p className="text-sm text-muted-foreground">
              A repository whose <code>.project-sync.yaml</code> says <code>tasks.source: linear</code> or{" "}
              <code>jira</code> reads its tasks with these credentials on every sync. The tasks are owned by
              the tracker: edit them there.
            </p>
            {error ? <Alert variant="destructive">{error}</Alert> : null}
            {trackers.isPending ? (
              <Skeleton className="h-24" />
            ) : trackers.isError ? (
              <Alert variant="destructive">Task trackers could not be loaded.</Alert>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Tracker</Th>
                    <Th>Credentials</Th>
                    <Th>Webhook</Th>
                    <Th>Changed</Th>
                    <Th className="sr-only">Actions</Th>
                  </tr>
                </thead>
                <tbody>
                  {PROVIDERS.map(({ provider, name }) => {
                    const t = byProvider.get(provider);
                    return (
                      <tr key={provider}>
                        <Td className="font-medium">{name}</Td>
                        <Td className="text-sm">
                          {t ? <Badge className={SET}>Set</Badge> : <Badge>Not set</Badge>}
                          {t?.site ? <span className="mt-1 block text-xs">{t.site}</span> : null}
                          {t?.email ? (
                            <span className="block text-xs text-muted-foreground">{t.email}</span>
                          ) : null}
                        </Td>
                        <Td className="text-sm">
                          {t?.webhook_secret_set_at ? <Badge className={SET}>On</Badge> : <Badge>Off</Badge>}
                        </Td>
                        <Td className="text-sm">{t ? timeFormat.format(new Date(t.updated_at)) : "Never"}</Td>
                        <Td className="whitespace-nowrap text-right">
                          <Button size="sm" variant="ghost" onClick={() => setSetting(provider)}>
                            {t ? "Replace" : "Set credentials"}
                          </Button>
                          {t ? (
                            <>
                              <Button size="sm" variant="ghost" onClick={() => setHooking(provider)}>
                                Webhook
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setRemoving(provider)}>
                                Remove
                              </Button>
                            </>
                          ) : null}
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}
      <SetCredentialsDialog
        provider={setting}
        replacing={setting !== null && byProvider.has(setting)}
        onClose={() => setSetting(null)}
        onSet={(provider, body) =>
          run(() => api.call(setTaskTrackerRoute, { params: { projectId, provider }, body }))
        }
      />
      <WebhookDialog
        projectId={projectId}
        tracker={hooking ? (byProvider.get(hooking) ?? null) : null}
        onClose={() => setHooking(null)}
        onSet={(provider, secret) =>
          run(() =>
            api.call(setTaskTrackerWebhookRoute, { params: { projectId, provider }, body: { secret } }),
          )
        }
        onRemove={(provider) =>
          run(() => api.call(removeTaskTrackerWebhookRoute, { params: { projectId, provider } }))
        }
      />
      <Dialog open={removing !== null} onOpenChange={(open) => (open ? null : setRemoving(null))}>
        <DialogContent
          title={`Remove the ${removing ? nameOf(removing) : ""} credentials?`}
          description="The tasks already read stay as they are. The next sync of a repository reading this tracker reports the credentials missing."
        >
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              onClick={async () => {
                const provider = removing;
                setRemoving(null);
                if (provider) {
                  await run(() => api.call(removeTaskTrackerRoute, { params: { projectId, provider } }));
                }
              }}
            >
              Remove credentials
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

const field = (id: string, text: string, hint: string | null, control: ReactNode) => (
  <div className="grid gap-1.5">
    <label htmlFor={id} className="text-sm font-medium">
      {text}
    </label>
    {control}
    {hint ? (
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {hint}
      </p>
    ) : null}
  </div>
);

type Credentials = { token: string } | { site: string; email: string; token: string };

function SetCredentialsDialog({
  provider,
  replacing,
  onClose,
  onSet,
}: {
  provider: TaskTrackerProvider | null;
  replacing: boolean;
  onClose: () => void;
  onSet: (provider: TaskTrackerProvider, body: Credentials) => Promise<boolean>;
}) {
  const empty = { site: "", email: "", token: "" };
  const [form, setForm] = useState(empty);
  const set = (f: keyof typeof empty) => (value: string) => setForm((v) => ({ ...v, [f]: value }));
  const close = () => {
    setForm(empty);
    onClose();
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!provider) return;
    const token = form.token.trim();
    const body: Credentials =
      provider === "jira" ? { site: form.site.trim(), email: form.email.trim(), token } : { token };
    if (await onSet(provider, body)) close();
  }

  const name = provider ? nameOf(provider) : "";
  return (
    <Dialog open={provider !== null} onOpenChange={(open) => (open ? null : close())}>
      <DialogContent
        className="max-w-lg"
        title={`${replacing ? "Replace" : "Set"} ${name} credentials`}
        description={
          provider === "jira"
            ? "Create an API token for the account at id.atlassian.com; it reads the issues that account can see."
            : "Create a personal API key in Linear under Settings → Account → Security & access."
        }
      >
        <form onSubmit={submit} className="grid gap-3">
          {provider === "jira" ? (
            <>
              {field(
                "tracker-site",
                "Site",
                "Your Jira address, such as https://acme.atlassian.net. The token is only sent there.",
                <Input
                  id="tracker-site"
                  type="url"
                  aria-describedby="tracker-site-hint"
                  value={form.site}
                  onChange={(e) => set("site")(e.target.value)}
                  placeholder="https://acme.atlassian.net"
                  maxLength={500}
                  required
                />,
              )}
              {field(
                "tracker-email",
                "Account email",
                null,
                <Input
                  id="tracker-email"
                  type="email"
                  value={form.email}
                  onChange={(e) => set("email")(e.target.value)}
                  maxLength={320}
                  required
                />,
              )}
            </>
          ) : null}
          {field(
            "tracker-token",
            provider === "jira" ? "API token" : "API key",
            "Stored encrypted. It is never shown again.",
            <Input
              id="tracker-token"
              type="password"
              autoComplete="off"
              aria-describedby="tracker-token-hint"
              value={form.token}
              onChange={(e) => set("token")(e.target.value)}
              maxLength={500}
              required
            />,
          )}
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit">Save credentials</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function WebhookDialog({
  projectId,
  tracker,
  onClose,
  onSet,
  onRemove,
}: {
  projectId: string;
  tracker: TaskTracker | null;
  onClose: () => void;
  onSet: (provider: TaskTrackerProvider, secret: string) => Promise<boolean>;
  onRemove: (provider: TaskTrackerProvider) => Promise<boolean>;
}) {
  const [secret, setSecret] = useState("");
  const close = () => {
    setSecret("");
    onClose();
  };
  const provider = tracker?.provider ?? "linear";
  const url =
    typeof window === "undefined" ? "" : `${window.location.origin}/api/webhooks/${provider}/${projectId}`;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (tracker && (await onSet(tracker.provider, secret.trim()))) close();
  }

  return (
    <Dialog open={tracker !== null} onOpenChange={(open) => (open ? null : close())}>
      <DialogContent
        className="max-w-lg"
        title={`${nameOf(provider)} webhook`}
        description={
          provider === "jira"
            ? "In Jira, under System → WebHooks, create a webhook for issue events with this URL and a secret, then paste the same secret here."
            : "In Linear, under Settings → API → Webhooks, create a webhook for issues with this URL, then paste the signing secret Linear shows."
        }
      >
        <form onSubmit={submit} className="grid gap-3">
          {field(
            "webhook-url",
            "Webhook URL",
            null,
            <Input id="webhook-url" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />,
          )}
          <p className="text-sm">
            {tracker?.webhook_secret_set_at
              ? `A signing secret was set ${timeFormat.format(new Date(tracker.webhook_secret_set_at))}. Changes at ${nameOf(provider)} are synced within a minute.`
              : `No signing secret yet: changes at ${nameOf(provider)} wait for the next push or the 6-hourly pull.`}
          </p>
          {field(
            "webhook-secret",
            "Signing secret",
            "Stored encrypted. It is never shown again.",
            <Input
              id="webhook-secret"
              type="password"
              autoComplete="off"
              aria-describedby="webhook-secret-hint"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              minLength={16}
              maxLength={500}
              required
            />,
          )}
          <div className="flex justify-end gap-2">
            {tracker?.webhook_secret_set_at ? (
              <Button
                type="button"
                variant="destructive"
                className="mr-auto"
                onClick={async () => {
                  if (tracker && (await onRemove(tracker.provider))) close();
                }}
              >
                Turn off webhook
              </Button>
            ) : null}
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit">Save secret</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
