// Jira as a task source (T-124, FR-13.1, FR-3.10; OQ-188) against real PostgreSQL and a Jira REST double: a manager
// sets the project's Jira site, account email and API token through the API (the token stored encrypted, never
// answered back, audited); a repository whose `.project-sync.yaml` says `tasks.source: jira` gets the project's
// issues as tasks, each status mapped to a canonical one with its name kept; the token only goes to the site the
// manager set; an issue gone from Jira is a `task.deleted` (cancelled) on a full resync; a failing Jira removes
// nothing. A webhook Jira signs (`X-Hub-Signature`) with the secret a manager set queues an incremental sync of the
// repository once per delivery (T-128, OQ-189); an unsigned or wrongly signed one is refused and queues nothing.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AuthConfig, buildServer, CaptureMailer, type SyncJob } from "@pip/api/server";
import { createDatabase, createSql, Keyring, withTenant } from "@pip/db";
import { adfToText, type JiraIssue, jiraIssuesToTasks } from "@pip/worker/adapters/jira";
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
const TOKEN = `ATATT${randomBytes(20).toString("hex")}`;
const EMAIL = "bot@acme.test";
const SITE = "https://acme.atlassian.test";
const WEBHOOK_SECRET = randomBytes(24).toString("hex");

const CONFIG = `version: 1
platform:
  project_id: fixture-project
  integration_id: fixture-integration-jira
repository:
  name: shop
  default_branch: main
tasks:
  source: jira
  jira:
    project: SHOP
  mapping:
    status:
      Code Review: in_review
      Waiting: blocked
`;

let app: FastifyInstance;
let cookie: string;
let orgId: string;
let projectId: string;
let integrationId: string;
let repoDir: string;

const adf = (...paragraphs: string[]) => ({
  type: "doc",
  version: 1,
  content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

/** A Jira status and its category (`new`, `indeterminate`, `done`). */
const status = (name: string, category: string) => ({ name, statusCategory: { key: category } });
const parentOf = (issueKey: string) => ({ key: issueKey });

const issue = (n: number, fields: Partial<JiraIssue["fields"]> = {}): JiraIssue => ({
  key: `SHOP-${n}`,
  fields: {
    summary: `Issue ${n}`,
    description: null,
    status: status("To Do", "new"),
    priority: { name: "Medium" },
    labels: [],
    assignee: null,
    issuetype: { name: "Story" },
    parent: null,
    updated: "2026-12-20T10:00:00.000+0000",
    ...fields,
  },
});

/** The project's issues the double answers, two per page so `nextPageToken` is followed. */
let jiraIssues: JiraIssue[] = [];
let failing = false;
const requested: string[] = [];
async function jiraApi(url: string, init?: RequestInit): Promise<Response> {
  requested.push(url);
  const u = new URL(url);
  if (u.origin !== SITE || u.pathname !== "/rest/api/3/search/jql")
    return new Response("{}", { status: 404 });
  const auth = new Headers(init?.headers).get("authorization");
  if (auth !== `Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64")}`) {
    return new Response("{}", { status: 401 });
  }
  if (failing) return new Response("{}", { status: 503 });
  if (u.searchParams.get("jql") !== 'project = "SHOP" ORDER BY key ASC') return Response.json({ issues: [] });
  const start = Number(u.searchParams.get("nextPageToken") ?? 0);
  const last = start + 2 >= jiraIssues.length;
  return Response.json({
    issues: jiraIssues.slice(start, start + 2),
    isLast: last,
    ...(last ? {} : { nextPageToken: String(start + 2) }),
  });
}

const readerFor = () => folderReader(repoDir, { committedAt: "2026-12-20T09:00:00.000Z" });
async function sync(kind: "initial" | "incremental" | "full"): Promise<SyncReport> {
  const handler = createSyncJobHandler(readerFor, quiet, {
    trackers: taskTrackerReader({ keyring, fetch: jiraApi }),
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
      assignee_external_id, parent_external_id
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
      organization_name: `Jira ${randomUUID().slice(0, 8)}`,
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
  repoDir = await mkdtemp(join(tmpdir(), "pip-jira-"));
  await writeFile(join(repoDir, ".project-sync.yaml"), CONFIG);
  await writeFile(join(repoDir, "README.md"), "# Shop\n\nIts tasks are in Jira.\n");
  app = buildServer({ checks: {}, auth: { db, config, mailer: new CaptureMailer({ log: quiet }) }, keyring });
  ({ orgId, cookie } = await signUp("Jo Owner"));
  const project = await call("POST", "/api/projects", { organization_id: orgId, name: "Shop" });
  projectId = project.json().id;
  const repositoryId = randomUUID();
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
    values (${repositoryId}, ${orgId}, ${projectId}, 'github', 'acme/shop', 'https://github.com/acme/shop', 'main')`;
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
  it("maps the status name, else its category, keeping the name", () => {
    const { tasks, diagnostics } = jiraIssuesToTasks(
      [
        issue(1, { status: status("Code Review", "indeterminate") }),
        issue(2, { status: status("Blocked", "indeterminate") }),
        issue(3, { status: status("Building", "indeterminate") }),
        issue(4, { status: status("Open", "new") }),
        issue(5, { status: status("Closed", "done") }),
      ],
      SITE,
      { "Code Review": "in_review" },
    );
    expect(diagnostics).toEqual([]);
    expect(tasks.map((t) => [t.external_id, t.status, t.original_status])).toEqual([
      ["SHOP-1", "in_review", "Code Review"],
      // A name that is a canonical status needs no mapping.
      ["SHOP-2", "blocked", "Blocked"],
      // Neither: the status category decides.
      ["SHOP-3", "in_progress", "Building"],
      ["SHOP-4", "todo", "Open"],
      ["SHOP-5", "done", "Closed"],
    ]);
  });

  it("reads Atlassian Document Format as plain text", () => {
    expect(
      adfToText({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Pay with " },
              { type: "text", text: "cards." },
            ],
          },
          {
            type: "bulletList",
            content: [
              {
                type: "listItem",
                content: [{ type: "paragraph", content: [{ type: "text", text: "Visa" }] }],
              },
              {
                type: "listItem",
                content: [{ type: "paragraph", content: [{ type: "text", text: "Amex" }] }],
              },
            ],
          },
        ],
      }),
    ).toBe("Pay with cards.\n\n- Visa\n\n- Amex");
    expect(adfToText(null)).toBeNull();
  });
});

describe("the project's Jira credentials", () => {
  it("need a site, an email and a token, of which the token is stored encrypted and never answered", async () => {
    const tokenOnly = await call("PUT", `/api/projects/${projectId}/task-trackers/jira`, { token: TOKEN });
    expect(tokenOnly.statusCode).toBe(400);
    const plainHttp = await call("PUT", `/api/projects/${projectId}/task-trackers/jira`, {
      site: "http://acme.atlassian.test",
      email: EMAIL,
      token: TOKEN,
    });
    expect(plainHttp.statusCode).toBe(400);

    const res = await call("PUT", `/api/projects/${projectId}/task-trackers/jira`, {
      site: `${SITE}/`,
      email: EMAIL,
      token: randomBytes(8).toString("hex"),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ provider: "jira", site: SITE, email: EMAIL });
    // Replacing the token keeps one row and audits a rotation.
    const again = await call("PUT", `/api/projects/${projectId}/task-trackers/jira`, {
      site: SITE,
      email: EMAIL,
      token: TOKEN,
    });
    expect(again.statusCode).toBe(200);
    expect(again.body).not.toContain(TOKEN);

    const rows = await owner`select token_ciphertext from task_trackers where project_id = ${projectId}`;
    expect(rows).toHaveLength(1);
    expect(Buffer.from(rows[0]?.token_ciphertext as Buffer).includes(Buffer.from(TOKEN))).toBe(false);
    const audits = await owner`select action, after from audit_log
      where organization_id = ${orgId} and target_type = 'task_tracker'`;
    expect(audits.map((a) => a.action).sort()).toEqual(["task_tracker.rotated", "task_tracker.set"]);
    expect(JSON.stringify(audits)).not.toContain(TOKEN);
    const list = await call("GET", `/api/projects/${projectId}/task-trackers`);
    expect(list.body).not.toContain(TOKEN);
  });
});

describe("Jira issues as tasks (FR-13.1)", () => {
  it("syncs the project's issues with their status, priority, type, assignee and parent", async () => {
    jiraIssues = [
      issue(1, {
        status: status("Code Review", "indeterminate"),
        description: adf("Checkout fails on Amex."),
        priority: { name: "Highest" },
        issuetype: { name: "Bug" },
        labels: ["checkout"],
        assignee: { accountId: "5b10ac8d82e05b22cc7d4ef5" },
      }),
      issue(2, {
        status: status("Waiting", "indeterminate"),
        parent: parentOf("SHOP-1"),
      }),
      issue(3, { status: status("Done", "done"), priority: { name: "Lowest" } }),
    ];
    const report = await sync("initial");
    expect(report.diagnostics).toEqual([]);
    expect(report.tasks).toMatchObject({ applied: 3 });
    // Every request went to the site the manager set, none elsewhere.
    expect(requested.every((u) => u.startsWith(`${SITE}/rest/api/3/search/jql?`))).toBe(true);
    expect(requested.length).toBe(2);

    expect(await tasksOf()).toEqual([
      expect.objectContaining({
        external_id: "SHOP-1",
        title: "Issue 1",
        description: "Checkout fails on Amex.",
        status: "in_review",
        original_status: "Code Review",
        type: "bug",
        priority: "urgent",
        labels: ["checkout"],
        assignee_external_id: "5b10ac8d82e05b22cc7d4ef5",
        source_url: `${SITE}/browse/SHOP-1`,
      }),
      expect.objectContaining({
        external_id: "SHOP-2",
        status: "blocked",
        original_status: "Waiting",
        parent_external_id: "SHOP-1",
      }),
      expect.objectContaining({ external_id: "SHOP-3", status: "done", priority: "low", type: "task" }),
    ]);
    const [stored] = await owner`select configuration->>'task_id_pattern' as pattern,
        configuration->>'task_source' as source
      from repository_integrations where id = ${integrationId}`;
    expect(stored).toEqual({ pattern: "SHOP-\\d+", source: "jira" });
  });

  it("removes nothing when Jira cannot be read", async () => {
    failing = true;
    jiraIssues = [];
    const report = await sync("full");
    failing = false;
    expect(report.diagnostics).toEqual([
      expect.objectContaining({ code: "unreadable", severity: "error", message: "Jira: HTTP 503" }),
    ]);
    expect(report).toMatchObject({ removed: { tasks: 0 } });
    expect((await tasksOf()).every((t) => t.status !== "cancelled")).toBe(true);
  });

  it("cancels the task of an issue gone from Jira on a full resync (OQ-114)", async () => {
    jiraIssues = [issue(1), issue(3, { status: status("Done", "done") })];
    const report = await sync("full");
    expect(report).toMatchObject({ removed: { tasks: 1 } });
    const tasks = await tasksOf();
    expect(tasks.find((t) => t.external_id === "SHOP-2")).toMatchObject({ status: "cancelled" });
    // SHOP-1 has no new version at Jira's end (same `updated`): a duplicate, still in review.
    expect(tasks.find((t) => t.external_id === "SHOP-1")).toMatchObject({ status: "in_review" });
  });
});

describe("the Jira webhook (T-128, OQ-189)", () => {
  const jobs: { id: string; data: SyncJob }[] = [];
  let hooks: FastifyInstance;
  beforeAll(() => {
    hooks = buildServer({
      checks: {},
      trackerWebhooks: { db, keyring, enqueueSync: async (queued) => void jobs.push(...queued) },
    });
  });
  afterAll(() => hooks.close());

  const issueUpdated = {
    timestamp: Date.now(),
    webhookEvent: "jira:issue_updated",
    issue: { key: "SHOP-1" },
  };
  const deliver = (
    body: object,
    opts: { identifier?: string | null; secret?: string; signature?: null; project?: string } = {},
  ) => {
    const payload = JSON.stringify(body);
    const signature = createHmac("sha256", opts.secret ?? WEBHOOK_SECRET)
      .update(payload)
      .digest("hex");
    return hooks.inject({
      method: "POST",
      url: `/api/webhooks/jira/${opts.project ?? projectId}`,
      headers: {
        "content-type": "application/json",
        ...(opts.identifier === null
          ? {}
          : { "x-atlassian-webhook-identifier": opts.identifier ?? randomUUID() }),
        ...(opts.signature === null ? {} : { "x-hub-signature": `sha256=${signature}` }),
      },
      payload,
    });
  };

  it("refuses every delivery until a manager sets the signing secret", async () => {
    const res = await deliver(issueUpdated);
    expect(res.statusCode).toBe(401);
    const set = await call("PUT", `/api/projects/${projectId}/task-trackers/jira/webhook`, {
      secret: WEBHOOK_SECRET,
    });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.body).not.toContain(WEBHOOK_SECRET);
    const list = await call("GET", `/api/projects/${projectId}/task-trackers`);
    expect(list.json().items).toEqual([
      expect.objectContaining({ provider: "jira", webhook_secret_set_at: expect.any(String) }),
    ]);
    expect(jobs).toEqual([]);
  });

  it("queues an incremental sync for a signed issue event, once per delivery", async () => {
    const identifier = "17654321";
    const first = await deliver(issueUpdated, { identifier });
    expect(first.statusCode, first.body).toBe(202);
    expect(first.json()).toMatchObject({ delivery: identifier, result: "queued", queued: 1 });
    await deliver(issueUpdated, { identifier });
    const expected = {
      id: `jira-${integrationId}-${identifier}`,
      data: {
        organization_id: orgId,
        project_id: projectId,
        kind: "incremental",
        integration_id: integrationId,
      },
    };
    expect(jobs).toEqual([expected, expected]);

    // Without Jira's delivery id, the same body is the same delivery.
    jobs.length = 0;
    await deliver(issueUpdated, { identifier: null });
    await deliver(issueUpdated, { identifier: null });
    expect(new Set(jobs.map((j) => j.id)).size).toBe(1);

    jobs.length = 0;
    const project = await deliver({ ...issueUpdated, webhookEvent: "project_updated" });
    expect(project.statusCode).toBe(202);
    expect(project.json()).toMatchObject({ result: "ignored", queued: 0 });
    expect(jobs).toEqual([]);
  });

  it("refuses an unsigned or wrongly signed delivery and queues nothing", async () => {
    const unsigned = await deliver(issueUpdated, { signature: null });
    const wrong = await deliver(issueUpdated, { secret: randomBytes(24).toString("hex") });
    const unknownProject = await deliver(issueUpdated, { project: randomUUID() });
    const notAProject = await deliver(issueUpdated, { project: "not-a-uuid" });
    for (const res of [unsigned, wrong, unknownProject, notAProject]) expect(res.statusCode).toBe(401);
    expect(jobs).toEqual([]);
  });

  it("refuses deliveries again once the secret is removed (audited)", async () => {
    const removed = await call("DELETE", `/api/projects/${projectId}/task-trackers/jira/webhook`);
    expect(removed.statusCode).toBe(204);
    const res = await deliver(issueUpdated);
    expect(res.statusCode).toBe(401);
    expect(jobs).toEqual([]);
    const again = await call("DELETE", `/api/projects/${projectId}/task-trackers/jira/webhook`);
    expect(again.statusCode).toBe(404);
    const audits = await owner`select action from audit_log
      where organization_id = ${orgId} and action like 'task_tracker.webhook%' order by created_at`;
    expect(audits.map((a) => a.action)).toEqual(["task_tracker.webhook_set", "task_tracker.webhook_removed"]);
  });
});
