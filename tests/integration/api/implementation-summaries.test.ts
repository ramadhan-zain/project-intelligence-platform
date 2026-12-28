// Implementation summaries (T-065, FR-8.7, OQ-149) against real PostgreSQL: the same summary through REST, MCP and
// an `implementation.summary` event is one record linked to the task, its pull request and commits; a different one
// is a new record; an agent's is marked agent-generated on the task's list; `task.write` submits; an event naming
// no known task is skipped.
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type AuthConfig, buildServer, CaptureMailer } from "@pip/api/server";
import {
  createApiToken,
  createDatabase,
  type NewProjectEvent,
  recordEvents,
  resolveApiToken,
  withTenant,
} from "@pip/db";
import { buildMcpServer } from "@pip/mcp/server";
import { processEvent } from "@pip/worker/processors";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const app = createDatabase(postgres(TEST_APP_URL, { max: 4 }));

const org = randomUUID();
const project = randomUUID();
const dev = randomUUID();
const viewer = randomUUID();
const repo = randomUUID();
const integration = randomUUID();
const ids = { task: "", pullRequest: "", commit: "" };
const tokens = { dev: "", viewer: "" };
const KNOWN_SHA = "a".repeat(40);
const LATER_SHA = "c".repeat(40);

let mcp: ReturnType<typeof buildMcpServer>;
let mcpUrl: URL;
let api: FastifyInstance;
const clients: Client[] = [];

/** The summary every path sends: commits out of order, to show the order does not matter. */
const SAME = {
  summary: "Retry a declined card once before failing.",
  changed_files: ["src/payments/retry.ts", "tests/retry.test.ts"],
  pull_request: 7,
  commits: [LATER_SHA, KNOWN_SHA],
};

async function issue(userId: string) {
  const issued = await withTenant(app.db, { orgId: org, userId }, (tx) =>
    createApiToken(tx, { organizationId: org, userId, name: "agent", scopes: ["read", "write"] }),
  );
  return issued.token.reveal();
}

const rest = (method: "GET" | "POST", url: string, bearer: string, payload?: object) =>
  api.inject({
    method,
    url,
    headers: { authorization: `Bearer ${bearer}` },
    ...(payload ? { payload } : {}),
  });

async function mcpCall(bearer: string, args: Record<string, unknown>) {
  const client = new Client({ name: "summaries-test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: { headers: { authorization: `Bearer ${bearer}` } },
    }),
  );
  clients.push(client);
  const result = (await client.callTool({ name: "submit_implementation_summary", arguments: args })) as {
    isError?: boolean;
    content: { text: string }[];
  };
  return { isError: result.isError === true, body: JSON.parse(result.content[0]?.text ?? "null") };
}

/** Stores an `implementation.summary` event as intake does and processes it as the worker does. */
async function viaEvent(payload: Record<string, unknown>) {
  return withTenant(app.db, { orgId: org, userId: null }, async (tx) => {
    const event: NewProjectEvent = {
      organizationId: org,
      projectId: project,
      repositoryId: repo,
      integrationId: integration,
      eventType: "implementation.summary",
      schemaVersion: 1,
      sourceType: "agent",
      sourceName: "claude-code",
      adapterVersion: "1.0.0",
      entityType: "task",
      entityExternalId: String(payload.task_external_id),
      externalEventId: randomUUID(),
      occurredAt: new Date(),
      sequence: null,
      payload,
      rawText: JSON.stringify(payload),
    };
    const { stored } = await recordEvents(tx, [event]);
    const row = stored[0];
    if (!row) throw new Error("event not stored");
    return processEvent(tx, row);
  });
}

const summaries = () =>
  owner`select id, created_via from implementation_summaries where organization_id = ${org} order by created_at`;

beforeAll(async () => {
  await owner`insert into users (id, email, name) values (${dev}, ${`${dev}@example.test`}, 'Dana Dev'),
    (${viewer}, ${`${viewer}@example.test`}, 'Vic Viewer')`;
  await owner`insert into organizations (id, name, slug) values (${org}, 'summaries', ${`summaries-${org}`})`;
  await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${org}, ${dev}, 'member', 'active'), (${org}, ${viewer}, 'member', 'active')`;
  await owner`insert into projects (id, organization_id, name, visibility)
    values (${project}, ${org}, 'Checkout', 'members')`;
  await owner`insert into project_members (organization_id, project_id, user_id, role)
    values (${org}, ${project}, ${dev}, 'developer'), (${org}, ${project}, ${viewer}, 'viewer')`;
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
    values (${repo}, ${org}, ${project}, 'github', 'acme/api', 'https://github.com/acme/api', 'main')`;
  await owner`insert into repository_integrations
      (id, organization_id, project_id, repository_id, adapter_type, adapter_version)
    values (${integration}, ${org}, ${project}, ${repo}, 'markdown', '1.0.0')`;
  const [task] = await owner`insert into tasks (organization_id, project_id, integration_id, source_type,
      external_id, title, status, source_path, source_reference)
    values (${org}, ${project}, ${integration}, 'repository_adapter', 'API-1', 'Retry a declined card',
      'in_progress', 'BACKLOG.md', 'BACKLOG.md#API-1') returning id`;
  ids.task = task?.id as string;
  const [pr] =
    await owner`insert into pull_requests (organization_id, project_id, repository_id, number, title,
      head_branch, base_branch, status, url)
    values (${org}, ${project}, ${repo}, 7, 'API-1 Retry', 'feature/API-1', 'main', 'open',
      'https://github.com/acme/api/pull/7') returning id`;
  ids.pullRequest = pr?.id as string;
  const [commit] = await owner`insert into commits (organization_id, project_id, repository_id, sha, message,
      author_name, committed_at, url)
    values (${org}, ${project}, ${repo}, ${KNOWN_SHA}, 'API-1 Retry once', 'Dana', now(),
      'https://github.com/acme/api/commit/aaaa') returning id`;
  ids.commit = commit?.id as string;

  tokens.dev = await issue(dev);
  tokens.viewer = await issue(viewer);

  mcp = buildMcpServer({
    db: app.db,
    resolveToken: (presented) => resolveApiToken(app.db, presented),
    log: () => {},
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
});

afterAll(async () => {
  for (const client of clients) await client.close().catch(() => {});
  if (mcp) await new Promise((resolve) => mcp.close(resolve));
  await api?.close();
  for (const table of [
    "implementation_summaries",
    "sync_results",
    "project_events",
    "commits",
    "pull_requests",
    "task_versions",
    "tasks",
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

describe("one summary, whichever path it came by (FR-8.7, OQ-149)", () => {
  let first = "";

  it("REST stores it linked to the task, its pull request and the commits the platform has", async () => {
    const res = await rest("POST", `/api/tasks/${ids.task}/implementation-summaries`, tokens.dev, SAME);
    expect(res.statusCode).toBe(201);
    const body = res.json();
    first = body.id;
    expect(body).toMatchObject({
      task_id: ids.task,
      summary: SAME.summary,
      changed_files: ["src/payments/retry.ts", "tests/retry.test.ts"],
      pull_request: { number: 7, id: ids.pullRequest, title: "API-1 Retry", status: "open" },
      commits: [
        { sha: KNOWN_SHA, id: ids.commit, url: "https://github.com/acme/api/commit/aaaa" },
        { sha: LATER_SHA, id: null, url: null },
      ],
      agent_generated: true,
    });
  });

  it("MCP with the same summary answers the stored record", async () => {
    const result = await mcpCall(tokens.dev, { task_id: ids.task, ...SAME });
    expect(result.isError).toBe(false);
    expect(result.body.implementation_summary).toEqual({ id: first, created: false });
  });

  it("an implementation.summary event with the same summary is applied onto the same record", async () => {
    const outcome = await viaEvent({ task_external_id: "API-1", ...SAME });
    expect(outcome).toEqual({ result: "applied", reason: null });
    expect(await summaries()).toEqual([{ id: first, created_via: "agent" }]);
  });

  it("REST with the same summary again answers 200 with the stored one", async () => {
    const res = await rest("POST", `/api/tasks/${ids.task}/implementation-summaries`, tokens.dev, {
      ...SAME,
      commits: [...SAME.commits].reverse(),
      summary: `  ${SAME.summary}\n`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().id).toBe(first);
    expect(await summaries()).toHaveLength(1);
  });

  it("a different summary for the same task is a new record, never an overwrite", async () => {
    const outcome = await viaEvent({
      task_external_id: "API-1",
      summary: "Retry tests added.",
      changed_files: ["tests/retry.test.ts"],
      commits: [],
    });
    expect(outcome).toEqual({ result: "applied", reason: null });
    const rows = await summaries();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.id).toBe(first);
  });

  it("the task lists its summaries newest first, agent-generated, links resolved when read", async () => {
    // The commit the first summary named arrives after it.
    const [later] = await owner`insert into commits (organization_id, project_id, repository_id, sha, message,
        author_name, committed_at) values (${org}, ${project}, ${repo}, ${LATER_SHA}, 'API-1 Tests', 'Dana', now())
      returning id`;
    const res = await rest("GET", `/api/tasks/${ids.task}/implementation-summaries`, tokens.viewer);
    expect(res.statusCode).toBe(200);
    const items = res.json().items;
    expect(items.map((s: { summary: string }) => s.summary)).toEqual(["Retry tests added.", SAME.summary]);
    expect(items.every((s: { agent_generated: boolean }) => s.agent_generated)).toBe(true);
    expect(items[1].commits).toEqual([
      { sha: KNOWN_SHA, id: ids.commit, url: "https://github.com/acme/api/commit/aaaa" },
      { sha: LATER_SHA, id: later?.id, url: null },
    ]);
  });

  it("every submission is audited", async () => {
    const rows = await owner`select actor_type, target_type from audit_log
      where organization_id = ${org} and action = 'implementation_summary.submitted' order by created_at`;
    expect(rows).toEqual([
      { actor_type: "agent", target_type: "implementation_summary" },
      { actor_type: "agent", target_type: "project_event" },
      { actor_type: "agent", target_type: "implementation_summary" },
    ]);
  });
});

describe("who may submit, and events it cannot place", () => {
  it("a viewer cannot submit one (task.write)", async () => {
    const res = await rest("POST", `/api/tasks/${ids.task}/implementation-summaries`, tokens.viewer, SAME);
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("forbidden");
  });

  it("a task of no project the caller reads is not found", async () => {
    const res = await rest("GET", `/api/tasks/${randomUUID()}/implementation-summaries`, tokens.dev);
    expect(res.statusCode).toBe(404);
  });

  it("an event naming no known task is skipped as unknown_task", async () => {
    const outcome = await viaEvent({
      task_external_id: "API-404",
      summary: "Lost",
      changed_files: [],
      commits: [],
    });
    expect(outcome).toEqual({ result: "skipped", reason: "unknown_task" });
  });
});
