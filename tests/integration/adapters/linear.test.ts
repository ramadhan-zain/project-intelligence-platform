// Linear as a task source (T-124, FR-13.1, FR-3.10; OQ-188) against real PostgreSQL and a Linear GraphQL double: a
// manager sets the project's Linear API key through the API (stored encrypted, never answered back, audited); a
// repository whose `.project-sync.yaml` says `tasks.source: linear` gets the team's issues as tasks, each state
// mapped to a canonical status with its name kept; an issue changed at Linear is read by the next incremental sync
// though the head did not move; one gone from Linear is a `task.deleted` (cancelled) on a full resync; without
// credentials the sync says so and removes nothing. A webhook signed with the signing secret a manager set queues an
// incremental sync of the repository once per delivery (T-128, OQ-189); an unsigned, wrongly signed or stale one is
// refused and queues nothing.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AuthConfig, buildServer, CaptureMailer, type SyncJob } from "@pip/api/server";
import { createDatabase, createSql, Keyring, withTenant } from "@pip/db";
import { type LinearIssue, linearIssuesToTasks } from "@pip/worker/adapters/linear";
import type { JobContext } from "@pip/worker/runtime";
import {
  createSyncJobHandler,
  folderReader,
  type SyncJobData,
  type SyncReport,
  taskTrackerReader,
} from "@pip/worker/sync";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = createSql(TEST_OWNER_URL);
const appSql = createSql(TEST_APP_URL);
const { db } = createDatabase(appSql);
const keyring = new Keyring(randomBytes(32).toString("hex"));
const config: AuthConfig = {
  secret: randomBytes(32).toString("hex"),
  publicUrl: "http://localhost:3000",
  secureCookies: false,
  rateLimit: { windowSeconds: 60, max: 1000 },
};
const quiet = () => {};
const TOKEN = `lin_api_${randomBytes(20).toString("hex")}`;
const LINEAR_URL = "https://api.linear.test/graphql";
const WEBHOOK_SECRET = `lin_wh_${randomBytes(24).toString("hex")}`;

const CONFIG = `version: 1
platform:
  project_id: fixture-project
  integration_id: fixture-integration-linear
repository:
  name: app
  default_branch: main
tasks:
  source: linear
  linear:
    team: ENG
  mapping:
    status:
      In Review: in_review
`;

let app: FastifyInstance;
let cookie: string;
let orgId: string;
let projectId: string;
let integrationId: string;
let repoDir: string;

const issue = (n: number, extra: Partial<LinearIssue> = {}): LinearIssue => ({
  identifier: `ENG-${n}`,
  title: `Issue ${n}`,
  description: `Body of ${n}`,
  url: `https://linear.app/acme/issue/ENG-${n}`,
  updatedAt: "2026-12-20T10:00:00.000Z",
  priority: 0,
  state: { name: "Todo", type: "unstarted" },
  assignee: null,
  labels: { nodes: [] },
  parent: null,
  ...extra,
});

/** The team's issues the double answers, two per page so the cursor is followed. */
let linearIssues: LinearIssue[] = [];
const seenAuth: string[] = [];
async function linearApi(url: string, init?: RequestInit): Promise<Response> {
  if (url !== LINEAR_URL) return new Response("{}", { status: 404 });
  const auth = new Headers(init?.headers).get("authorization") ?? "";
  seenAuth.push(auth);
  if (auth !== TOKEN) return Response.json({ errors: [{ message: "Authentication required" }] });
  const { variables } = JSON.parse(String(init?.body)) as {
    variables: { team: string; after: string | null };
  };
  if (variables.team !== "ENG") return Response.json({ errors: [{ message: "unknown team" }] });
  const start = variables.after ? Number(variables.after) : 0;
  const nodes = linearIssues.slice(start, start + 2);
  const more = start + 2 < linearIssues.length;
  return Response.json({
    data: { issues: { nodes, pageInfo: { hasNextPage: more, endCursor: more ? String(start + 2) : null } } },
  });
}

const readerFor = () => folderReader(repoDir, { committedAt: "2026-12-20T09:00:00.000Z" });
async function sync(kind: "initial" | "incremental" | "full"): Promise<SyncReport> {
  const handler = createSyncJobHandler(readerFor, quiet, {
    trackers: taskTrackerReader({ keyring, fetch: linearApi, linearApiUrl: LINEAR_URL }),
  });
  return withTenant(db, { orgId, userId: null }, (tx) =>
    handler({
      job: { data: { organization_id: orgId, kind, integration_id: integrationId } },
      tenant: { orgId, userId: null },
      tx,
    } as unknown as JobContext<SyncJobData>),
  ) as Promise<SyncReport>;
}

const tasksOf = () =>
  owner`select external_id, title, description, status, original_status, type, priority, labels, source_url,
      source_type, assignee_external_id, parent_external_id
    from tasks where integration_id = ${integrationId} order by external_id`;

const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, who = cookie) =>
  app.inject({ method, url, cookies: { pip_session: who }, ...(payload ? { payload } : {}) });

async function signUp(name: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up",
    payload: {
      name,
      email: `user-${randomUUID()}@example.test`,
      password: "correct horse battery",
      organization_name: `Linear ${randomUUID().slice(0, 8)}`,
    },
  });
  expect(res.statusCode).toBe(201);
  return {
    orgId: res.json().memberships[0].organization.id as string,
    cookie: res.cookies.find((c) => c.name === "pip_session")?.value as string,
  };
}

beforeAll(async () => {
  await owner`delete from auth_rate_limits`;
  repoDir = await mkdtemp(join(tmpdir(), "pip-linear-"));
  await writeFile(join(repoDir, ".project-sync.yaml"), CONFIG);
  await writeFile(join(repoDir, "README.md"), "# App\n\nIts tasks are in Linear.\n");
  app = buildServer({ checks: {}, auth: { db, config, mailer: new CaptureMailer({ log: quiet }) }, keyring });
  ({ orgId, cookie } = await signUp("Lin Owner"));
  const project = await call("POST", "/api/projects", { organization_id: orgId, name: "Linear app" });
  projectId = project.json().id;
  const repositoryId = randomUUID();
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
    values (${repositoryId}, ${orgId}, ${projectId}, 'github', 'acme/app', 'https://github.com/acme/app', 'main')`;
  const [row] = await owner`insert into repository_integrations (organization_id, project_id, repository_id,
      adapter_type, adapter_version, configuration, sync_mode, status)
    values (${orgId}, ${projectId}, ${repositoryId}, 'github', '1.0.0', '{}', 'hybrid', 'pending') returning id`;
  integrationId = row?.id as string;
});

afterAll(async () => {
  await app.close();
  await rm(repoDir, { recursive: true, force: true });
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

describe("mapping (FR-3.10)", () => {
  it("maps the state's name, else its type, keeping the name", () => {
    const { tasks, diagnostics } = linearIssuesToTasks(
      [
        issue(1, { state: { name: "In Review", type: "started" } }),
        issue(2, { state: { name: "In Progress", type: "started" } }),
        issue(3, { state: { name: "Doing", type: "started" } }),
        issue(4, { state: { name: "Triage", type: "triage" } }),
        issue(5, { state: { name: "Shipped", type: "completed" } }),
        issue(6, { state: { name: "Canceled", type: "canceled" } }),
      ],
      { "In Review": "in_review" },
    );
    expect(diagnostics).toEqual([]);
    expect(tasks.map((t) => [t.external_id, t.status, t.original_status])).toEqual([
      ["ENG-1", "in_review", "In Review"],
      // A name that is a canonical status needs no mapping.
      ["ENG-2", "in_progress", "In Progress"],
      // Neither: the state's type decides.
      ["ENG-3", "in_progress", "Doing"],
      ["ENG-4", "backlog", "Triage"],
      ["ENG-5", "done", "Shipped"],
      ["ENG-6", "cancelled", "Canceled"],
    ]);
  });

  it("refuses a mapping to an unknown status", () => {
    const result = linearIssuesToTasks([issue(1)], { Todo: "someday" });
    expect(result.tasks).toEqual([]);
    expect(result.diagnostics[0]).toMatchObject({ code: "invalid_mapping", severity: "error" });
  });
});

describe("the project's Linear credentials", () => {
  it("are stored encrypted, never answered, and audited without the token", async () => {
    const res = await call("PUT", `/api/projects/${projectId}/task-trackers/linear`, { token: TOKEN });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain(TOKEN);
    expect(res.json()).toMatchObject({ project_id: projectId, provider: "linear", site: null, email: null });

    const [row] =
      await owner`select token_ciphertext, token_key_id from task_trackers where project_id = ${projectId}`;
    expect(Buffer.from(row?.token_ciphertext as Buffer).includes(Buffer.from(TOKEN))).toBe(false);
    expect(row?.token_key_id).toBe(keyring.currentKeyId);
    const audits = await owner`select action, after from audit_log
      where organization_id = ${orgId} and target_type = 'task_tracker'`;
    expect(audits.map((a) => a.action)).toEqual(["task_tracker.set"]);
    expect(JSON.stringify(audits)).not.toContain(TOKEN);

    const list = await call("GET", `/api/projects/${projectId}/task-trackers`);
    expect(list.json().items).toEqual([expect.objectContaining({ provider: "linear" })]);
    expect(list.body).not.toContain(TOKEN);
  });

  it("are for managers only, and Linear takes a token alone", async () => {
    const other = await signUp("Oz Outsider");
    const res = await call("GET", `/api/projects/${projectId}/task-trackers`, undefined, other.cookie);
    expect(res.statusCode).toBe(404);
    const withSite = await call("PUT", `/api/projects/${projectId}/task-trackers/linear`, {
      site: "https://evil.test",
      email: "a@example.test",
      token: TOKEN,
    });
    expect(withSite.statusCode).toBe(400);
    const unknown = await call("PUT", `/api/projects/${projectId}/task-trackers/trello`, { token: TOKEN });
    expect(unknown.statusCode).toBe(400);
  });
});

describe("Linear issues as tasks (FR-13.1)", () => {
  it("syncs the team's issues with their status, priority, labels, assignee and parent", async () => {
    linearIssues = [
      issue(1, {
        state: { name: "In Review", type: "started" },
        priority: 2,
        assignee: { email: "dev@example.test" },
        labels: { nodes: [{ name: "Bug" }, { name: "checkout" }] },
      }),
      issue(2, { state: { name: "Done", type: "completed" }, parent: { identifier: "ENG-1" } }),
      issue(3, { state: { name: "Backlog", type: "backlog" }, priority: 1 }),
    ];
    const report = await sync("initial");
    expect(report.diagnostics).toEqual([]);
    expect(report.tasks).toMatchObject({ applied: 3 });
    // The API key went to Linear as its Authorization header, on both pages.
    expect(seenAuth.length).toBeGreaterThanOrEqual(2);
    expect(seenAuth.every((a) => a === TOKEN)).toBe(true);

    expect(await tasksOf()).toEqual([
      expect.objectContaining({
        external_id: "ENG-1",
        title: "Issue 1",
        description: "Body of 1",
        status: "in_review",
        original_status: "In Review",
        type: "bug",
        priority: "high",
        labels: ["Bug", "checkout"],
        assignee_external_id: "dev@example.test",
        source_url: "https://linear.app/acme/issue/ENG-1",
        source_type: "repository_adapter",
      }),
      expect.objectContaining({ external_id: "ENG-2", status: "done", parent_external_id: "ENG-1" }),
      expect.objectContaining({ external_id: "ENG-3", status: "backlog", priority: "urgent", type: "task" }),
    ]);
    const [stored] = await owner`select configuration->>'task_id_pattern' as pattern,
        configuration->>'task_source' as source
      from repository_integrations where id = ${integrationId}`;
    // `Fixes ENG-1` in a commit of this repository links to the task (T-043).
    expect(stored).toEqual({ pattern: "ENG-\\d+", source: "linear" });
  });

  it("reads an issue changed at Linear on the next incremental sync, though the head did not move", async () => {
    linearIssues = linearIssues.map((i) =>
      i.identifier === "ENG-3"
        ? { ...i, state: { name: "In Progress", type: "started" }, updatedAt: "2026-12-21T08:00:00.000Z" }
        : i,
    );
    const report = await sync("incremental");
    expect(report).toMatchObject({ kind: "incremental", tasks: { applied: 1, duplicate: 2 } });
    const third = (await tasksOf()).find((t) => t.external_id === "ENG-3");
    expect(third).toMatchObject({ status: "in_progress", original_status: "In Progress" });
  });

  it("cancels the task of an issue gone from Linear on a full resync (OQ-114)", async () => {
    linearIssues = linearIssues.filter((i) => i.identifier !== "ENG-2");
    const report = await sync("full");
    expect(report).toMatchObject({ removed: { tasks: 1 } });
    const gone = (await tasksOf()).find((t) => t.external_id === "ENG-2");
    expect(gone).toMatchObject({ status: "cancelled" });
    const [deleted] = await owner`select count(*)::int as n from project_events
      where integration_id = ${integrationId} and event_type = 'task.deleted' and entity_external_id = 'ENG-2'`;
    expect(deleted?.n).toBe(1);
  });

  it("keeps the webhook signing secret encrypted, never answered, audited without it (T-128)", async () => {
    const res = await call("PUT", `/api/projects/${projectId}/task-trackers/linear/webhook`, {
      secret: WEBHOOK_SECRET,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain(WEBHOOK_SECRET);
    expect(res.json().webhook_secret_set_at).toEqual(expect.any(String));
    const [row] = await owner`select webhook_secret_ciphertext, webhook_secret_key_id from task_trackers
      where project_id = ${projectId}`;
    expect(Buffer.from(row?.webhook_secret_ciphertext as Buffer).includes(Buffer.from(WEBHOOK_SECRET))).toBe(
      false,
    );
    expect(row?.webhook_secret_key_id).toBe(keyring.currentKeyId);
    const audits = await owner`select action, after from audit_log
      where organization_id = ${orgId} and action = 'task_tracker.webhook_set'`;
    expect(audits).toEqual([expect.objectContaining({ after: { provider: "linear", replaced: false } })]);
    expect(JSON.stringify(audits)).not.toContain(WEBHOOK_SECRET);
    const tooShort = await call("PUT", `/api/projects/${projectId}/task-trackers/linear/webhook`, {
      secret: "x",
    });
    expect(tooShort.statusCode).toBe(400);
  });

  it("queues an incremental sync for a signed issue delivery, once per delivery", async () => {
    const { jobs, deliver, close } = webhookServer();
    try {
      const delivery = randomUUID();
      const first = await deliver(issueDelivery(), { delivery });
      expect(first.statusCode, first.body).toBe(202);
      expect(first.json()).toMatchObject({ delivery, result: "queued", queued: 1 });
      // A redelivery names the same job, which the queue keeps once.
      const again = await deliver(issueDelivery(), { delivery });
      expect(again.statusCode).toBe(202);
      const expected = {
        id: `linear-${integrationId}-${delivery}`,
        data: {
          organization_id: orgId,
          project_id: projectId,
          kind: "incremental",
          integration_id: integrationId,
        },
      };
      expect(jobs).toEqual([expected, expected]);

      // Not about an issue: signed, answered, nothing queued.
      const comment = await deliver({ ...issueDelivery(), type: "Comment" });
      expect(comment.statusCode).toBe(202);
      expect(comment.json()).toMatchObject({ result: "ignored", queued: 0 });
      expect(jobs).toHaveLength(2);
    } finally {
      await close();
    }
  });

  it("refuses an unsigned, wrongly signed or stale delivery and queues nothing", async () => {
    const { jobs, deliver, close } = webhookServer();
    try {
      const unsigned = await deliver(issueDelivery(), { signature: null });
      const wrong = await deliver(issueDelivery(), { secret: `${WEBHOOK_SECRET}x` });
      const stale = await deliver({ ...issueDelivery(), webhookTimestamp: Date.now() - 5 * 60_000 });
      const unknownProject = await deliver(issueDelivery(), { project: randomUUID() });
      // Jira's route has no secret for this project: a Linear-signed body is refused there too.
      const otherTracker = await deliver(issueDelivery(), { provider: "jira" });
      for (const res of [unsigned, wrong, stale, unknownProject, otherTracker]) {
        expect(res.statusCode, res.body).toBe(401);
      }
      expect(jobs).toEqual([]);
    } finally {
      await close();
    }
  });

  it("without credentials reports them missing and removes nothing", async () => {
    const removed = await call("DELETE", `/api/projects/${projectId}/task-trackers/linear`);
    expect(removed.statusCode).toBe(204);
    const report = await sync("full");
    expect(report.diagnostics).toEqual([
      expect.objectContaining({ area: "tasks", code: "credentials_missing", severity: "error" }),
    ]);
    expect(report).toMatchObject({ removed: { tasks: 0 } });
    const open = (await tasksOf()).filter((t) => t.status !== "cancelled");
    expect(open.map((t) => t.external_id)).toEqual(["ENG-1", "ENG-3"]);
    const [audit] = await owner`select action, before from audit_log
      where organization_id = ${orgId} and action = 'task_tracker.removed'`;
    expect(audit?.before).toMatchObject({ provider: "linear" });
  });

  it("refuses deliveries once the credentials, with their webhook secret, are removed", async () => {
    const { jobs, deliver, close } = webhookServer();
    try {
      const res = await deliver(issueDelivery());
      expect(res.statusCode).toBe(401);
      expect(jobs).toEqual([]);
    } finally {
      await close();
    }
  });
});

const issueDelivery = () => ({
  action: "update",
  type: "Issue",
  data: { identifier: "ENG-3" },
  webhookTimestamp: Date.now(),
});

/** A server with the tracker webhooks only, capturing the sync jobs it queues. */
function webhookServer() {
  const jobs: { id: string; data: SyncJob }[] = [];
  const server = buildServer({
    checks: {},
    trackerWebhooks: { db, keyring, enqueueSync: async (queued) => void jobs.push(...queued) },
  });
  const deliver = (
    body: object,
    opts: { delivery?: string; secret?: string; signature?: null; project?: string; provider?: string } = {},
  ) => {
    const payload = JSON.stringify(body);
    const signature = createHmac("sha256", opts.secret ?? WEBHOOK_SECRET)
      .update(payload)
      .digest("hex");
    return server.inject({
      method: "POST",
      url: `/api/webhooks/${opts.provider ?? "linear"}/${opts.project ?? projectId}`,
      headers: {
        "content-type": "application/json",
        "linear-delivery": opts.delivery ?? randomUUID(),
        "linear-event": "Issue",
        ...(opts.signature === null ? {} : { "linear-signature": signature }),
      },
      payload,
    });
  };
  return { jobs, deliver, close: () => server.close() };
}
