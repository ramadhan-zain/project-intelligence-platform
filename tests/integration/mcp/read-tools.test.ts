// MCP read tools (T-063, FR-8.1, AC-14, AC-15, AC-19, NFR-10, OQ-143) against real PostgreSQL, through the MCP SDK's
// own client over Streamable HTTP with an API token, as Claude Code connects (docs/integrations/mcp.md): the eight
// tools of the contract are listed with their input schemas, each answers from the context engine with provenance
// per item, and what the token's user may not read is a tool error (`isError`), never empty data. A revoked token
// is refused on its next request.
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ContextAmbiguousError, ContextForbiddenError } from "@pip/api/context";
import { MCP_READ_TOOL_NAMES, MCP_WRITE_TOOL_NAMES, McpReadToolInputs } from "@pip/contracts";
import { createApiToken, createDatabase, resolveApiToken, revokeApiToken, withTenant } from "@pip/db";
import { buildMcpServer, toToolError } from "@pip/mcp/server";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const app = createDatabase(postgres(TEST_APP_URL, { max: 4 }));

const org = randomUUID();
const otherOrg = randomUUID();
const project = randomUUID();
/** Visible to members only; the developer is not one. */
const closedProject = randomUUID();
const foreignProject = randomUUID();
const dev = randomUUID();
/** Another member, author of a private document. */
const other = randomUUID();
const repo = randomUUID();
const ids: Record<string, string> = {};

let server: ReturnType<typeof buildMcpServer>;
let url: URL;
let token: string;
const clients: Client[] = [];

async function connect(bearer: string): Promise<Client> {
  const client = new Client({ name: "read-tools-test", version: "0" });
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { authorization: `Bearer ${bearer}` } },
  });
  await client.connect(transport);
  clients.push(client);
  return client;
}

type ToolResult = { isError?: boolean; content: { type: string; text: string }[] };
async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as ToolResult;
  const body = JSON.parse(result.content[0]?.text ?? "null");
  return { isError: result.isError === true, body };
}

beforeAll(async () => {
  await owner`insert into users (id, email, name) values (${dev}, ${`${dev}@example.test`}, 'Dana Dev'),
    (${other}, ${`${other}@example.test`}, 'Olly Other')`;
  for (const id of [org, otherOrg]) {
    await owner`insert into organizations (id, name, slug) values (${id}, 'mcp', ${`mcp-${id}`})`;
  }
  await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${org}, ${dev}, 'member', 'active'), (${otherOrg}, ${dev}, 'member', 'active')`;
  await owner`insert into projects (id, organization_id, name, visibility)
    values (${project}, ${org}, 'Checkout', 'members'), (${closedProject}, ${org}, 'Closed', 'members'),
           (${foreignProject}, ${otherOrg}, 'Foreign', 'organization')`;
  await owner`insert into project_members (organization_id, project_id, user_id, role)
    values (${org}, ${project}, ${dev}, 'developer')`;
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
    values (${repo}, ${org}, ${project}, 'github', 'acme/api', 'https://github.com/acme/api', 'main')`;
  const [i] = await owner`insert into repository_integrations
      (organization_id, project_id, repository_id, adapter_type, adapter_version)
    values (${org}, ${project}, ${repo}, 'markdown', '1') returning id`;
  const integration = i?.id as string;

  const [task] =
    await owner`insert into tasks (organization_id, project_id, integration_id, source_type, external_id,
      title, status, source_path, source_reference, source_url)
    values (${org}, ${project}, ${integration}, 'repository_adapter', 'API-1', 'Retry a declined card (REQ-1)',
      'in_progress', 'BACKLOG.md', 'BACKLOG.md#API-1', 'https://github.com/acme/api/blob/main/BACKLOG.md')
    returning id`;
  ids.task = task?.id as string;
  const [closedTask] = await owner`insert into tasks (organization_id, project_id, title)
    values (${org}, ${closedProject}, 'Secret') returning id`;
  ids.closedTask = closedTask?.id as string;

  const [doc] = await owner`insert into documents (organization_id, project_id, repository_id, integration_id,
      external_id, title, type, origin, content, source_path, source_reference, source_commit)
    values (${org}, ${project}, ${repo}, ${integration}, 'CLAUDE.md', 'CLAUDE', 'agent_instructions', 'repository',
      'Run make test before you push.', 'CLAUDE.md', 'CLAUDE.md', ${"a".repeat(40)}) returning id`;
  ids.doc = doc?.id as string;
  const [privateDoc] =
    await owner`insert into documents (organization_id, project_id, title, type, visibility,
      created_by, content)
    values (${org}, ${project}, 'Not yours', 'overview', 'private', ${other}, 'secret') returning id`;
  ids.privateDoc = privateDoc?.id as string;

  const [decision] = await owner`insert into technical_decisions (organization_id, project_id, repository_id,
      integration_id, external_id, title, decision, origin, source_path, source_reference)
    values (${org}, ${project}, ${repo}, ${integration}, 'ADR-1', 'Use PostgreSQL',
      'PostgreSQL is the source of truth', 'repository', 'docs/adr/0001.md', 'docs/adr/0001.md') returning id`;
  ids.decision = decision?.id as string;

  const [req] = await owner`insert into requirements (organization_id, project_id, code, title, status)
    values (${org}, ${project}, 'REQ-1', 'Retry a declined card', 'approved') returning id`;
  ids.req = req?.id as string;
  await owner`insert into requirement_versions (organization_id, project_id, requirement_id, version, title,
      description, acceptance_criteria, status, approval_status, approved_at)
    values (${org}, ${project}, ${ids.req}, 1, 'Retry a declined card', 'Once', 'Given a declined card…',
      'approved', 'approved', now())`;
  await owner`insert into qa_results (organization_id, project_id, task_id, requirement_id, title)
    values (${org}, ${project}, ${ids.task}, ${ids.req}, 'Declined card retry')`;

  const [pr] =
    await owner`insert into pull_requests (organization_id, project_id, repository_id, number, title,
      head_branch, base_branch, status, url)
    values (${org}, ${project}, ${repo}, 7, 'API-1 Retry', 'feature/API-1', 'main', 'open',
      'https://github.com/acme/api/pull/7') returning id`;
  ids.pr = pr?.id as string;
  const [commit] = await owner`insert into commits (organization_id, project_id, repository_id, sha, message,
      author_name, committed_at, url)
    values (${org}, ${project}, ${repo}, ${"b".repeat(40)}, 'API-1 Retry once', 'Dana', now(),
      'https://github.com/acme/api/commit/bbbb') returning id`;
  ids.commit = commit?.id as string;
  await owner`insert into task_pull_requests (organization_id, project_id, task_id, pull_request_id, source)
    values (${org}, ${project}, ${ids.task}, ${ids.pr}, 'branch')`;
  await owner`insert into task_commits (organization_id, project_id, task_id, commit_id, source)
    values (${org}, ${project}, ${ids.task}, ${ids.commit}, 'message')`;
  await owner`insert into decision_changes (organization_id, project_id, decision_id, pull_request_id, source)
    values (${org}, ${project}, ${ids.decision}, ${ids.pr}, 'manual')`;

  await owner`insert into project_events (organization_id, project_id, repository_id, integration_id, event_type,
      schema_version, source_type, source_name, entity_type, entity_external_id, external_event_id, occurred_at,
      payload, payload_sha256)
    values (${org}, ${project}, ${repo}, ${integration}, 'git.push', 1, 'git_provider', 'github', 'branch', 'main',
      'evt-1', now(), '{}', ${"0".repeat(64)})`;

  const issued = await withTenant(app.db, { orgId: org, userId: dev }, (tx) =>
    createApiToken(tx, { organizationId: org, userId: dev, name: "Claude Code", scopes: ["read"] }),
  );
  token = issued.token.reveal();

  server = buildMcpServer({ db: app.db, resolveToken: (presented) => resolveApiToken(app.db, presented) });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
});

afterAll(async () => {
  for (const client of clients) await client.close().catch(() => {});
  if (server) await new Promise((resolve) => server.close(resolve));
  await owner`alter table requirement_versions disable trigger requirement_versions_frozen`;
  try {
    for (const table of [
      "decision_changes",
      "task_commits",
      "task_pull_requests",
      "commits",
      "pull_requests",
      "project_events",
      "qa_results",
      "requirement_versions",
      "requirements",
      "technical_decisions",
      "document_versions",
      "documents",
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
      await owner`delete from ${owner(table)} where organization_id in (${org}, ${otherOrg})`;
    }
  } finally {
    await owner`alter table requirement_versions enable trigger requirement_versions_frozen`;
  }
  await owner`delete from organizations where id in (${org}, ${otherOrg})`;
  await owner`delete from users where id in (${dev}, ${other})`;
  await owner.end({ timeout: 5 });
  await app.sql.end({ timeout: 5 });
});

describe("connection (FR-8.1)", () => {
  it("connects with an API token and lists the eight read tools, then the write tools (contract 1.1)", async () => {
    const client = await connect(token);
    expect(client.getServerVersion()?.name).toBe("project-intelligence-platform");
    const { tools: all } = await client.listTools();
    expect(all.map((t) => t.name)).toEqual([...MCP_READ_TOOL_NAMES, ...MCP_WRITE_TOOL_NAMES]);
    const tools = all.filter((t) => (MCP_READ_TOOL_NAMES as string[]).includes(t.name));
    expect(tools).toHaveLength(8);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.description).toBeTruthy();
      expect(tool.inputSchema.type).toBe("object");
    }
    expect(tools.find((t) => t.name === "get_project_tasks")?.inputSchema.required).toEqual(["project_id"]);
    // The contract's snapshot carries the same inputs.
    expect(Object.keys(McpReadToolInputs.shape)).toEqual(MCP_READ_TOOL_NAMES);
  });

  it("refuses a missing, unknown or revoked token over HTTP", async () => {
    const post = (headers: Record<string, string>) =>
      fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...headers,
        },
        body: "{}",
      });
    const missing = await post({});
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toContain("Bearer");
    expect((await post({ authorization: "Bearer pip_pat_nope" })).status).toBe(401);

    const second = await withTenant(app.db, { orgId: org, userId: dev }, (tx) =>
      createApiToken(tx, { organizationId: org, userId: dev, name: "Revoked", scopes: ["read"] }),
    );
    const client = await connect(second.token.reveal());
    expect((await client.listTools()).tools).toHaveLength(13);
    await withTenant(app.db, { orgId: org, userId: dev }, (tx) => revokeApiToken(tx, second.record.id));
    await expect(client.listTools()).rejects.toThrow(/unauthorized/);
  });
});

describe("read tools (AC-14, AC-15)", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connect(token);
  });

  it("get_project_overview: project, counts, repositories, documents", async () => {
    const { isError, body } = await call(client, "get_project_overview", { project_id: project });
    expect(isError).toBe(false);
    expect(body.project).toMatchObject({ id: project, name: "Checkout" });
    expect(body.repositories.items.map((r: { full_name: string }) => r.full_name)).toEqual(["acme/api"]);
    expect(body.task_counts).toMatchObject({ in_progress: 1 });
  });

  it("get_repository_context: conventions with content when asked, provenance on each document", async () => {
    const { body } = await call(client, "get_repository_context", {
      repository_id: repo,
      include_content: true,
    });
    expect(body.repository).toMatchObject({ id: repo, full_name: "acme/api" });
    expect(body.conventions[0]).toMatchObject({
      path: "CLAUDE.md",
      content: "Run make test before you push.",
      provenance: { authority: "authoritative", source: { type: "repository", path: "CLAUDE.md" } },
    });
  });

  it("get_project_tasks: canonical tasks with their source", async () => {
    const { body } = await call(client, "get_project_tasks", { project_id: project, status: "in_progress" });
    expect(body.total).toBe(1);
    expect(body.items[0]).toMatchObject({
      external_id: "API-1",
      status: "in_progress",
      provenance: { authority: "authoritative", source: { type: "markdown", path: "BACKLOG.md" } },
    });
  });

  it("get_recent_activity: events with provenance", async () => {
    const { body } = await call(client, "get_recent_activity", { project_id: project, limit: 5 });
    expect(body.items[0]).toMatchObject({
      event_type: "git.push",
      provenance: { authority: "authoritative", source: { type: "git_provider", name: "github" } },
    });
  });

  it("get_project_requirements: the approved version, for the project or for one task", async () => {
    const all = await call(client, "get_project_requirements", { project_id: project });
    expect(all.body.items).toEqual([
      expect.objectContaining({
        code: "REQ-1",
        approved: expect.objectContaining({ version: 1, acceptance_criteria: "Given a declined card…" }),
        provenance: { authority: "authoritative", source: { type: "platform" } },
      }),
    ]);
    const forTask = await call(client, "get_project_requirements", {
      project_id: project,
      task_id: ids.task,
    });
    expect(forTask.body.items[0]).toMatchObject({ code: "REQ-1", related_by: ["qa_result", "mention"] });
  });

  it("get_technical_decisions: a structured text match", async () => {
    const { body } = await call(client, "get_technical_decisions", {
      project_id: project,
      query: "source truth",
    });
    expect(body.items).toEqual([
      expect.objectContaining({
        external_id: "ADR-1",
        provenance: expect.objectContaining({ authority: "authoritative" }),
      }),
    ]);
    expect(
      (await call(client, "get_technical_decisions", { project_id: project, query: "mysql" })).body.total,
    ).toBe(0);
  });

  it("get_document: by id or by path, with content, version and provenance", async () => {
    const byId = await call(client, "get_document", { document_id: ids.doc });
    expect(byId.body).toMatchObject({
      id: ids.doc,
      version: 1,
      content: "Run make test before you push.",
      content_truncated: false,
      provenance: { source: { commit: "a".repeat(40) } },
    });
    const byPath = await call(client, "get_document", { project_id: project, path: "CLAUDE.md" });
    expect(byPath.body.id).toBe(ids.doc);
  });

  it("get_related_entities: a task's requirements, pull requests, commits, QA results and decisions", async () => {
    const { isError, body } = await call(client, "get_related_entities", {
      entity_type: "task",
      entity_id: ids.task,
    });
    expect(isError).toBe(false);
    expect(body.entity).toMatchObject({ type: "task", label: "API-1 Retry a declined card (REQ-1)" });
    expect(body.requirements.items.map((r: { code: string }) => r.code)).toEqual(["REQ-1"]);
    expect(body.pull_requests).toEqual([
      expect.objectContaining({
        number: 7,
        linked_by: "branch",
        provenance: { authority: "authoritative", source: expect.objectContaining({ type: "git_provider" }) },
      }),
    ]);
    expect(body.commits[0]).toMatchObject({
      linked_by: "message",
      provenance: { source: { commit: "b".repeat(40) } },
    });
    expect(body.qa_results.map((q: { title: string }) => q.title)).toEqual(["Declined card retry"]);
    expect(body.decisions.map((d: { external_id: string }) => d.external_id)).toEqual(["ADR-1"]);
    expect(body.omitted).toEqual([]);

    const fromPr = await call(client, "get_related_entities", {
      entity_type: "pull_request",
      entity_id: ids.pr,
    });
    expect(fromPr.body.tasks).toEqual([
      expect.objectContaining({ external_id: "API-1", linked_by: "branch" }),
    ]);
    expect(fromPr.body.decisions.map((d: { title: string }) => d.title)).toEqual(["Use PostgreSQL"]);
    const fromReq = await call(client, "get_related_entities", {
      entity_type: "requirement",
      entity_id: ids.req,
    });
    expect(fromReq.body.tasks).toEqual([expect.objectContaining({ id: ids.task, linked_by: "qa_result" })]);
  });
});

describe("denied access is a tool error, never empty data (AC-19, NFR-10)", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connect(token);
  });

  it.each([
    ["a project of another organization", "get_project_overview", () => ({ project_id: foreignProject })],
    ["a members-only project the user is not in", "get_project_tasks", () => ({ project_id: closedProject })],
    ["a project that does not exist", "get_recent_activity", () => ({ project_id: randomUUID() })],
    [
      "a task of a closed project",
      "get_related_entities",
      () => ({ entity_type: "task", entity_id: ids.closedTask }),
    ],
    ["someone else's private document", "get_document", () => ({ document_id: ids.privateDoc })],
  ])("%s → not_found", async (_case, name, args) => {
    const { isError, body } = await call(client, name, args());
    expect(isError).toBe(true);
    expect(body).toMatchObject({ error: "not_found" });
  });

  it("invalid arguments are refused before any read", async () => {
    const result = (await client.callTool({
      name: "get_project_tasks",
      arguments: { project_id: "not-a-uuid" },
    })) as ToolResult;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/project_id/);
    const both = (await client.callTool({
      name: "get_document",
      arguments: { document_id: ids.doc, project_id: project, path: "CLAUDE.md" },
    })) as ToolResult;
    expect(both.isError).toBe(true);
  });

  it("a section the caller's grants do not reach maps to forbidden; an ambiguous path to ambiguous", () => {
    expect(toToolError(new ContextForbiddenError("tasks"))).toMatchObject({ code: "forbidden" });
    expect(toToolError(new ContextAmbiguousError(2))).toMatchObject({ code: "ambiguous" });
    expect(toToolError(new Error("db down"))).toMatchObject({ code: "internal", message: "Internal error" });
  });
});
