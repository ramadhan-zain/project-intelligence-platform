// MCP write tools (T-064, FR-8.2, FR-8.3, FR-8.5, BR-012, AC-16, AC-17, OQ-050, OQ-146) against real PostgreSQL,
// through the MCP SDK's client with API tokens: a write needs a `write` token and the user's project permission;
// a status the task's source owns is refused with the reason; every write is stored as the agent's, audited with
// actor type `agent`, and shown agent-generated over REST until a person (never a token) accepts it.
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type AuthConfig, buildServer, CaptureMailer } from "@pip/api/server";
import { createApiToken, createDatabase, resolveApiToken, withTenant } from "@pip/db";
import { buildMcpServer } from "@pip/mcp/server";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const app = createDatabase(postgres(TEST_APP_URL, { max: 4 }));

const org = randomUUID();
const project = randomUUID();
const otherProject = randomUUID();
const dev = randomUUID();
const viewer = randomUUID();
const repo = randomUUID();
const ids = { source: "", native: "", elsewhere: "" };
const tokens = { write: "", read: "", viewer: "", personWrite: "" };

let mcp: ReturnType<typeof buildMcpServer>;
let mcpUrl: URL;
let api: FastifyInstance;
/** A person's session: the owner who accepts. */
let person: { userId: string; cookie: string };
const clients: Client[] = [];

async function connect(bearer: string): Promise<Client> {
  const client = new Client({ name: "write-tools-test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: { headers: { authorization: `Bearer ${bearer}` } },
    }),
  );
  clients.push(client);
  return client;
}

type ToolResult = { isError?: boolean; content: { type: string; text: string }[] };
async function call(bearer: string, name: string, args: Record<string, unknown>) {
  const client = await connect(bearer);
  const result = (await client.callTool({ name, arguments: args })) as ToolResult;
  return { isError: result.isError === true, body: JSON.parse(result.content[0]?.text ?? "null") };
}

const rest = (
  method: "GET" | "POST" | "PATCH",
  url: string,
  as: { bearer?: string; cookie?: string },
  payload?: object,
) =>
  api.inject({
    method,
    url,
    ...(as.bearer ? { headers: { authorization: `Bearer ${as.bearer}` } } : {}),
    ...(as.cookie ? { cookies: { pip_session: as.cookie } } : {}),
    ...(payload ? { payload } : {}),
  });

const audit = (action: string) =>
  owner`select actor_type, actor_id, target_type, target_id, before, after from audit_log
    where organization_id = ${org} and action = ${action} order by created_at`;

async function issue(userId: string, scopes: ("read" | "write")[]) {
  const issued = await withTenant(app.db, { orgId: org, userId }, (tx) =>
    createApiToken(tx, { organizationId: org, userId, name: "agent", scopes }),
  );
  return issued.token.reveal();
}

beforeAll(async () => {
  await owner`delete from auth_rate_limits`;
  await owner`insert into users (id, email, name) values (${dev}, ${`${dev}@example.test`}, 'Dana Dev'),
    (${viewer}, ${`${viewer}@example.test`}, 'Vic Viewer')`;
  await owner`insert into organizations (id, name, slug) values (${org}, 'mcp-write', ${`mcp-write-${org}`})`;
  await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${org}, ${dev}, 'member', 'active'), (${org}, ${viewer}, 'member', 'active')`;
  await owner`insert into projects (id, organization_id, name, visibility)
    values (${project}, ${org}, 'Checkout', 'members'), (${otherProject}, ${org}, 'Other', 'members')`;
  await owner`insert into project_members (organization_id, project_id, user_id, role)
    values (${org}, ${project}, ${dev}, 'developer'), (${org}, ${project}, ${viewer}, 'viewer')`;
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
    values (${repo}, ${org}, ${project}, 'github', 'acme/api', 'https://github.com/acme/api', 'main')`;
  const [i] = await owner`insert into repository_integrations
      (organization_id, project_id, repository_id, adapter_type, adapter_version)
    values (${org}, ${project}, ${repo}, 'markdown', '1') returning id`;
  const [source] = await owner`insert into tasks (organization_id, project_id, integration_id, source_type,
      external_id, title, status, source_path, source_reference)
    values (${org}, ${project}, ${i?.id}, 'repository_adapter', 'API-1', 'Retry a declined card', 'in_progress',
      'BACKLOG.md', 'BACKLOG.md#API-1') returning id`;
  ids.source = source?.id as string;
  const [native] = await owner`insert into tasks (organization_id, project_id, title, status)
    values (${org}, ${project}, 'Write the runbook', 'todo') returning id`;
  ids.native = native?.id as string;
  const [elsewhere] = await owner`insert into tasks (organization_id, project_id, title)
    values (${org}, ${otherProject}, 'Elsewhere') returning id`;
  ids.elsewhere = elsewhere?.id as string;

  tokens.write = await issue(dev, ["read", "write"]);
  tokens.read = await issue(dev, ["read"]);
  tokens.viewer = await issue(viewer, ["read", "write"]);

  mcp = buildMcpServer({
    db: app.db,
    resolveToken: (presented) => resolveApiToken(app.db, presented),
    log: (entry) => console.error(JSON.stringify(entry)),
  });
  await new Promise<void>((resolve) => mcp.listen(0, "127.0.0.1", resolve));
  mcpUrl = new URL(`http://127.0.0.1:${(mcp.address() as AddressInfo).port}/mcp`);

  const config: AuthConfig = {
    secret: randomBytes(32).toString("hex"),
    publicUrl: "http://localhost:3000",
    secureCookies: false,
    rateLimit: { windowSeconds: 60, max: 1000 },
  };
  api = buildServer({
    checks: {},
    auth: { db: app.db, config, mailer: new CaptureMailer({ log: () => {} }) },
  });
  const signUp = await api.inject({
    method: "POST",
    url: "/api/auth/sign-up",
    payload: {
      name: "Pat Person",
      email: `pat-${randomUUID()}@example.test`,
      password: "correct horse battery",
      organization_name: `Own ${randomUUID().slice(0, 8)}`,
    },
  });
  person = {
    userId: signUp.json().user.id,
    cookie: signUp.cookies.find((c) => c.name === "pip_session")?.value as string,
  };
  await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${org}, ${person.userId}, 'owner', 'active')`;
  tokens.personWrite = await issue(person.userId, ["read", "write"]);
});

afterAll(async () => {
  for (const client of clients) await client.close().catch(() => {});
  if (mcp) await new Promise((resolve) => mcp.close(resolve));
  await api?.close();
  // An approved requirement version is frozen by a trigger, the owner included: skip triggers for this one
  // transaction-local delete.
  await owner.begin(async (t) => {
    await t`set local session_replication_role = replica`;
    await t`delete from requirement_versions where organization_id = ${org}`;
  });
  for (const table of [
    "sync_results",
    "project_events",
    "document_versions",
    "documents",
    "task_comments",
    "task_versions",
    "tasks",
    "approvals",
    "change_requests",
    "requirements",
    "repository_integrations",
    "repositories",
    "project_members",
    "api_tokens",
    "audit_log",
    "projects",
    "organization_members",
  ]) {
    await owner`delete from ${owner(table)} where organization_id = ${org}`;
  }
  await owner`delete from organizations where id = ${org}`;
  await owner`delete from users where id in (${dev}, ${viewer})`;
  await owner.end({ timeout: 5 });
  await app.sql.end({ timeout: 5 });
});

describe("authorization and source ownership (FR-8.3)", () => {
  it("a read token, or a viewer's token, may not write", async () => {
    const read = await call(tokens.read as string, "update_task_status", {
      task_id: ids.native,
      status: "done",
    });
    expect(read).toMatchObject({ isError: true, body: { error: "forbidden" } });
    const seen = await call(tokens.viewer as string, "update_task_status", {
      task_id: ids.native,
      status: "done",
    });
    expect(seen).toMatchObject({ isError: true, body: { error: "forbidden" } });
    const [task] = await owner`select status, agent_changed_at from tasks where id = ${ids.native}`;
    expect(task).toEqual({ status: "todo", agent_changed_at: null });
  });

  it("update_task_status on a task whose source owns its status is refused with the reason", async () => {
    const result = await call(tokens.write as string, "update_task_status", {
      task_id: ids.source,
      status: "done",
    });
    expect(result.isError).toBe(true);
    expect(result.body.error).toBe("source_owned");
    expect(result.body.message).toContain("status");
    const [task] = await owner`select status, version from tasks where id = ${ids.source}`;
    expect(task).toEqual({ status: "in_progress", version: 1 });
    expect(await audit("task.status_updated")).toEqual([]);
  });

  it("a task of a project the user is not in is not found", async () => {
    const result = await call(tokens.write as string, "update_task_status", {
      task_id: ids.elsewhere,
      status: "done",
    });
    expect(result).toMatchObject({ isError: true, body: { error: "not_found" } });
  });
});

describe("agent writes are stored as the agent's and audited (BR-012, AC-16, AC-17)", () => {
  it("update_task_status with a note: an agent version and an agent comment, audited", async () => {
    const result = await call(tokens.write as string, "update_task_status", {
      task_id: ids.native,
      status: "in_progress",
      note: "Started on the runbook.",
    });
    expect(result.isError).toBe(false);
    expect(result.body).toMatchObject({ task: { status: "in_progress", version: 2 }, changed: true });
    expect(result.body.task.agent).toMatchObject({ accepted_at: null, accepted_by: null });

    const [version] = await owner`select via, changed_by from task_versions where task_id = ${ids.native}
      order by version desc limit 1`;
    expect(version).toEqual({ via: "agent", changed_by: dev });
    const [comment] =
      await owner`select created_via, author_id, body from task_comments where task_id = ${ids.native}`;
    expect(comment).toEqual({ created_via: "agent", author_id: dev, body: "Started on the runbook." });
    expect(await audit("task.status_updated")).toEqual([
      {
        actor_type: "agent",
        actor_id: dev,
        target_type: "task",
        target_id: ids.native,
        before: { status: "todo" },
        after: { status: "in_progress", comment_id: result.body.comment_id },
      },
    ]);
  });

  it("add_project_note: an agent document, or with a task an agent comment", async () => {
    const note = await call(tokens.write as string, "add_project_note", {
      project_id: project,
      text: "## Flaky checkout test\n\nRetries hide a race in the card mock.",
    });
    expect(note.body.note).toMatchObject({ type: "document", title: "Flaky checkout test" });
    const [doc] =
      await owner`select origin, type, content, accepted_at from documents where id = ${note.body.note.id as string}`;
    expect(doc).toMatchObject({ origin: "agent", type: "development_notes", accepted_at: null });

    const comment = await call(tokens.write as string, "add_project_note", {
      project_id: project,
      task_id: ids.source,
      text: "Blocked on the payment sandbox.",
    });
    expect(comment.body.note).toMatchObject({ type: "task_comment", task_id: ids.source });
    // A task of another project is not this project's.
    const wrong = await call(tokens.write as string, "add_project_note", {
      project_id: project,
      task_id: ids.elsewhere,
      text: "x",
    });
    expect(wrong).toMatchObject({ isError: true, body: { error: "not_found" } });
    expect((await audit("document.created")).map((a) => a.actor_type)).toEqual(["agent"]);
    expect((await audit("task_comment.created")).map((a) => a.actor_type)).toEqual(["agent"]);
  });

  it("publish_progress: an agent event on the timeline, already applied", async () => {
    const result = await call(tokens.write as string, "publish_progress", {
      project_id: project,
      task_id: ids.source,
      summary: "Retry logic done, tests next.",
      status: "in_review",
    });
    expect(result.isError).toBe(false);
    const [event] = await owner`select e.event_type, e.source_type, e.source_name, e.entity_type,
        e.entity_external_id, e.payload, r.result
      from project_events e left join sync_results r on r.event_id = e.id where e.id = ${result.body.event.id as string}`;
    expect(event).toMatchObject({
      event_type: "progress.published",
      source_type: "agent",
      source_name: "mcp",
      entity_type: "task",
      entity_external_id: "API-1",
      payload: { task_external_id: "API-1", task_id: ids.source, summary: "Retry logic done, tests next." },
      result: "applied",
    });
    // The reported status is the agent's report: the task's own status is unchanged.
    const [task] = await owner`select status from tasks where id = ${ids.source}`;
    expect(task?.status).toBe("in_progress");
    const activity = await rest("GET", `/api/projects/${project}/activity`, { bearer: tokens.write });
    expect(activity.statusCode).toBe(200);
    expect(activity.json().items.map((i: { event_type: string }) => i.event_type)).toContain(
      "progress.published",
    );
  });

  it("submit_implementation_summary: the task's summary record, stored once, and an applied event", async () => {
    const args = {
      task_id: ids.source,
      summary: "Added a single retry for declined cards.",
      changed_files: ["src/payments/retry.ts"],
      pull_request: 7,
    };
    const result = await call(tokens.write as string, "submit_implementation_summary", args);
    expect(result.isError).toBe(false);
    expect(result.body.implementation_summary).toMatchObject({ created: true });
    const [event] = await owner`select e.event_type, e.source_type, e.payload, r.result
      from project_events e left join sync_results r on r.event_id = e.id where e.id = ${result.body.event.id as string}`;
    expect(event).toMatchObject({
      event_type: "implementation.summary",
      source_type: "agent",
      payload: {
        task_external_id: "API-1",
        changed_files: ["src/payments/retry.ts"],
        pull_request: 7,
        commits: [],
      },
      result: "applied",
    });
    const again = await call(tokens.write as string, "submit_implementation_summary", args);
    expect(again.body.implementation_summary).toEqual({
      id: result.body.implementation_summary.id,
      created: false,
    });
    const summaries = await owner`select task_id, created_via, created_by, pull_request_number
      from implementation_summaries where organization_id = ${org}`;
    expect(summaries).toEqual([
      { task_id: ids.source, created_via: "agent", created_by: dev, pull_request_number: 7 },
    ]);
    expect((await audit("implementation_summary.submitted")).map((a) => a.actor_type)).toEqual([
      "agent",
      "agent",
    ]);
  });

  it("create_change_request stores a draft change request, the agent's, audited (T-081, OQ-176)", async () => {
    const [approved] = await owner`insert into requirements (organization_id, project_id, code, title,
        acceptance_criteria, status, approval_status)
      values (${org}, ${project}, 'REQ-1', 'Pay by card', 'Retried once', 'approved', 'approved') returning id`;
    await owner`insert into requirement_versions (organization_id, project_id, requirement_id, version, title,
        description, acceptance_criteria, status, approval_status, approved_at)
      values (${org}, ${project}, ${approved?.id}, 1, 'Pay by card', '', 'Retried once', 'approved', 'approved',
        now())`;
    const [draft] = await owner`insert into requirements (organization_id, project_id, code, title)
      values (${org}, ${project}, 'REQ-2', 'Receipts') returning id`;
    const args = {
      requirement_id: approved?.id as string,
      description: "Retry declined cards twice\n\nBanks decline the first try.",
      reason: "Fewer lost sales",
      impact: [{ entity_type: "task", entity_id: ids.source, note: "Retry job" }],
      proposed: { acceptance_criteria: "Retried twice" },
    };

    // A developer's token: the role may not raise change requests.
    expect(await call(tokens.write as string, "create_change_request", args)).toMatchObject({
      isError: true,
      body: { error: "forbidden" },
    });
    expect(
      await call(tokens.personWrite as string, "create_change_request", {
        ...args,
        requirement_id: randomUUID(),
      }),
    ).toMatchObject({ isError: true, body: { error: "not_found" } });
    expect(
      await call(tokens.personWrite as string, "create_change_request", {
        ...args,
        requirement_id: draft?.id,
      }),
    ).toMatchObject({ isError: true, body: { error: "invalid_arguments" } });

    const result = await call(tokens.personWrite as string, "create_change_request", args);
    expect(result).toMatchObject({
      body: {
        change_request: { code: "CR-1", status: "draft", requirement_id: approved?.id, base_version: 1 },
      },
    });
    const [stored] = await owner`select title, created_via, created_by, proposed, status from change_requests
      where requirement_id = ${approved?.id as string}`;
    expect({ ...stored }).toEqual({
      title: "Retry declined cards twice",
      created_via: "agent",
      created_by: person.userId,
      proposed: { acceptance_criteria: "Retried twice" },
      status: "draft",
    });
    const [entry] = await audit("change_request.created");
    expect(entry).toMatchObject({
      actor_type: "agent",
      actor_id: person.userId,
      target_type: "change_request",
    });
    // The requirement is unchanged until a person submits it and it is approved.
    const [req] = await owner`select version from requirements where id = ${approved?.id as string}`;
    expect(req?.version).toBe(1);
  });
});

describe("agent-generated until a person accepts it (R-17, OQ-050)", () => {
  it("REST shows the task, its comment and the note as the agent's", async () => {
    const task = (await rest("GET", `/api/tasks/${ids.native}`, { cookie: person.cookie })).json();
    expect(task.agent).toMatchObject({ accepted_at: null, accepted_by: null });
    const history = (await rest("GET", `/api/tasks/${ids.native}/history`, { cookie: person.cookie })).json();
    expect(history.items[0].actor).toMatchObject({ type: "agent", id: dev });
    const comments = (
      await rest("GET", `/api/tasks/${ids.native}/comments`, { cookie: person.cookie })
    ).json();
    expect(comments.items[0].agent).toMatchObject({ accepted_at: null });
    // A task no agent touched has no mark.
    const source = (await rest("GET", `/api/tasks/${ids.source}`, { cookie: person.cookie })).json();
    expect(source.agent).toBeNull();
    // The read tools say the same in the provenance.
    const read = await call(tokens.read, "get_project_tasks", { project_id: project });
    const authority = Object.fromEntries(
      read.body.items.map((t: { id: string; provenance: { authority: string } }) => [
        t.id,
        t.provenance.authority,
      ]),
    );
    expect(authority).toMatchObject({ [ids.native]: "agent_generated", [ids.source]: "authoritative" });
  });

  it("an API token may not accept; a person accepts, audited, and the next agent change waits again", async () => {
    const byToken = await rest("POST", `/api/tasks/${ids.native}/accept`, { bearer: tokens.write });
    expect(byToken.statusCode).toBe(403);

    const accepted = await rest("POST", `/api/tasks/${ids.native}/accept`, { cookie: person.cookie });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().agent).toMatchObject({ accepted_by: person.userId });
    expect(accepted.json().agent.accepted_at).toBeTruthy();
    expect((await audit("task.accepted")).map((a) => [a.actor_type, a.target_id])).toEqual([
      ["user", ids.native],
    ]);
    // Accepting again changes nothing.
    await rest("POST", `/api/tasks/${ids.native}/accept`, { cookie: person.cookie });
    expect(await audit("task.accepted")).toHaveLength(1);

    // A REST write with an API token is an agent's too: the mark is back, waiting.
    const [{ version }] = (await owner`select version from tasks where id = ${ids.native}`) as unknown as [
      { version: number },
    ];
    const patched = await api.inject({
      method: "PATCH",
      url: `/api/tasks/${ids.native}`,
      headers: { authorization: `Bearer ${tokens.write}`, "if-match": `"${version}"` },
      payload: { status: "in_review" },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().agent).toMatchObject({ accepted_at: null, accepted_by: null });
  });

  it("a person accepts an agent comment and an agent document", async () => {
    const [comment] = await owner`select id from task_comments where task_id = ${ids.native}`;
    const c = await rest("POST", `/api/comments/${comment?.id}/accept`, { cookie: person.cookie });
    expect(c.statusCode).toBe(200);
    expect(c.json().agent).toMatchObject({ accepted_by: person.userId });

    const [doc] = await owner`select id from documents where organization_id = ${org} and origin = 'agent'`;
    const d = await rest("POST", `/api/documents/${doc?.id}/accept`, { cookie: person.cookie });
    expect(d.statusCode).toBe(200);
    expect(d.json().agent).toMatchObject({ accepted_by: person.userId });
    expect((await audit("document.accepted")).map((a) => a.actor_type)).toEqual(["user"]);
    expect(
      (await rest("POST", `/api/comments/${randomUUID()}/accept`, { cookie: person.cookie })).statusCode,
    ).toBe(404);
  });
});
