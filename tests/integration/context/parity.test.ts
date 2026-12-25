// REST context routes parity (T-066, FR-8.4, NFR-11, OQ-148) against real PostgreSQL: for each read tool of the
// MCP tools contract, the REST route under `/api/projects/:projectId/context` answers the same payload for the
// same arguments, with a session or an API token, and its answer matches the route's response schema exactly.
// An entity of another project is not found through this project's routes; an ambiguous path is `409`.
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type AuthConfig, buildServer, CaptureMailer } from "@pip/api/server";
import { CONTEXT_ROUTES, MCP_READ_TOOL_NAMES } from "@pip/contracts";
import { createApiToken, createDatabase, createSql, resolveApiToken, withTenant } from "@pip/db";
import { buildMcpServer } from "@pip/mcp/server";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = createSql(TEST_OWNER_URL);
const appSql = createSql(TEST_APP_URL);
const { db } = createDatabase(appSql);
const config: AuthConfig = {
  secret: randomBytes(32).toString("hex"),
  publicUrl: "http://localhost:3000",
  secureCookies: false,
  rateLimit: { windowSeconds: 60, max: 1000 },
};

const org = randomUUID();
const project = randomUUID();
const otherProject = randomUUID();
const repoApi = randomUUID();
const repoWeb = randomUUID();
const otherRepo = randomUUID();
const ids = { task: "", document: "", pullRequest: "", commit: "", otherTask: "", otherDocument: "" };

let api: FastifyInstance;
let mcp: ReturnType<typeof buildMcpServer>;
let client: Client;
let person: { userId: string; cookie: string; token: string };

beforeAll(async () => {
  await owner`delete from auth_rate_limits`;
  api = buildServer({ checks: {}, auth: { db, config, mailer: new CaptureMailer({ log: () => {} }) } });
  const signUp = await api.inject({
    method: "POST",
    url: "/api/auth/sign-up",
    payload: {
      name: "Pat Parity",
      email: `pat-${randomUUID()}@example.test`,
      password: "correct horse battery",
      organization_name: `Own ${randomUUID().slice(0, 8)}`,
    },
  });
  const userId = signUp.json().user.id as string;
  await owner`insert into organizations (id, name, slug) values (${org}, 'parity', ${`parity-${org}`})`;
  await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${org}, ${userId}, 'owner', 'active')`;
  await owner`insert into projects (id, organization_id, name, description, visibility)
    values (${project}, ${org}, 'Checkout', 'Checkout service', 'members'), (${otherProject}, ${org}, 'Other', null, 'members')`;
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
    values (${repoApi}, ${org}, ${project}, 'github', 'acme/api', 'https://github.com/acme/api', 'main'),
           (${repoWeb}, ${org}, ${project}, 'github', 'acme/web', 'https://github.com/acme/web', 'main'),
           (${otherRepo}, ${org}, ${otherProject}, 'github', 'acme/other', 'https://github.com/acme/other', 'main')`;
  const [i] = await owner`insert into repository_integrations
      (organization_id, project_id, repository_id, adapter_type, adapter_version)
    values (${org}, ${project}, ${repoApi}, 'markdown', '1') returning id`;
  await owner`insert into milestones (organization_id, project_id, name, status) values (${org}, ${project}, 'Beta', 'active')`;
  const [task] =
    await owner`insert into tasks (organization_id, project_id, integration_id, source_type, external_id,
      title, description, status, source_path, source_reference)
    values (${org}, ${project}, ${i?.id as string}, 'repository_adapter', 'API-1', 'Retry a declined card',
      'Retry once, then give up (REQ-1).', 'in_progress', 'BACKLOG.md', 'BACKLOG.md#API-1') returning id`;
  ids.task = task?.id as string;
  await owner`insert into tasks (organization_id, project_id, title, type, status)
    values (${org}, ${project}, 'Receipt totals are off', 'bug', 'todo')`;
  const [otherTask] = await owner`insert into tasks (organization_id, project_id, title)
    values (${org}, ${otherProject}, 'Elsewhere') returning id`;
  ids.otherTask = otherTask?.id as string;
  const [doc] = await owner`insert into documents (organization_id, project_id, repository_id, integration_id,
      external_id, title, type, origin, content, source_path, source_reference, source_commit)
    values (${org}, ${project}, ${repoApi}, ${i?.id as string}, 'CLAUDE.md', 'CLAUDE', 'agent_instructions',
      'repository', '# Conventions', 'CLAUDE.md', 'CLAUDE.md', ${"a".repeat(40)}) returning id`;
  ids.document = doc?.id as string;
  // The same path in a second repository of the project: by path alone it is ambiguous.
  const [web] = await owner`insert into repository_integrations
      (organization_id, project_id, repository_id, adapter_type, adapter_version)
    values (${org}, ${project}, ${repoWeb}, 'markdown', '1') returning id`;
  await owner`insert into documents (organization_id, project_id, repository_id, integration_id, external_id, title,
      type, origin, content, source_path, source_reference)
    values (${org}, ${project}, ${repoWeb}, ${web?.id as string}, 'README.md', 'Web README', 'overview', 'repository',
      'Web', 'README.md', 'README.md'),
           (${org}, ${project}, ${repoApi}, ${i?.id as string}, 'README.md', 'API README', 'overview', 'repository',
      'API', 'README.md', 'README.md')`;
  // REQ-1 is named in the task's description: a related requirement (OQ-140).
  await owner`insert into requirements (organization_id, project_id, code, title, description, status, version,
      approval_status)
    values (${org}, ${project}, 'REQ-1', 'Retry a declined card', 'Once', 'draft', 1, 'not_requested')`;
  const [otherDoc] = await owner`insert into documents (organization_id, project_id, title, type, content)
    values (${org}, ${otherProject}, 'Other notes', 'custom', 'x') returning id`;
  ids.otherDocument = otherDoc?.id as string;
  await owner`insert into technical_decisions (organization_id, project_id, repository_id, integration_id,
      external_id, title, decision, context, origin, source_path, source_reference)
    values (${org}, ${project}, ${repoApi}, ${i?.id as string}, 'ADR-1', 'Use PostgreSQL',
      'PostgreSQL is the source of truth', 'We need transactions', 'repository', 'docs/adr/0001.md',
      'docs/adr/0001.md')`;
  const [pr] =
    await owner`insert into pull_requests (organization_id, project_id, repository_id, number, title,
      head_branch, base_branch, status, url)
    values (${org}, ${project}, ${repoApi}, 7, 'API-1 Retry', 'feature/API-1', 'main', 'open',
      'https://github.com/acme/api/pull/7') returning id`;
  ids.pullRequest = pr?.id as string;
  const [commit] = await owner`insert into commits (organization_id, project_id, repository_id, sha, message,
      author_name, committed_at, url)
    values (${org}, ${project}, ${repoApi}, ${"b".repeat(40)}, 'API-1 Retry once', 'Dana', now(),
      'https://github.com/acme/api/commit/bbbb') returning id`;
  ids.commit = commit?.id as string;
  await owner`insert into task_pull_requests (organization_id, project_id, task_id, pull_request_id, source)
    values (${org}, ${project}, ${ids.task}, ${ids.pullRequest}, 'branch')`;
  await owner`insert into task_commits (organization_id, project_id, task_id, commit_id, source)
    values (${org}, ${project}, ${ids.task}, ${ids.commit}, 'message')`;
  await owner`insert into project_events (organization_id, project_id, repository_id, integration_id, event_type,
      schema_version, source_type, source_name, entity_type, entity_external_id, external_event_id, occurred_at,
      payload, payload_sha256)
    values (${org}, ${project}, ${repoApi}, ${i?.id as string}, 'task.updated', 1, 'repository_adapter', 'markdown',
      'task', 'API-1', ${randomUUID()}, now(), '{}'::jsonb, ${"0".repeat(64)})`;

  const issued = await withTenant(db, { orgId: org, userId }, (tx) =>
    createApiToken(tx, { organizationId: org, userId, name: "parity", scopes: ["read"] }),
  );
  person = {
    userId,
    cookie: signUp.cookies.find((c) => c.name === "pip_session")?.value as string,
    token: issued.token.reveal(),
  };
  mcp = buildMcpServer({ db, resolveToken: (presented) => resolveApiToken(db, presented) });
  await new Promise<void>((resolve) => mcp.listen(0, "127.0.0.1", resolve));
  client = new Client({ name: "parity-test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${(mcp.address() as AddressInfo).port}/mcp`),
      {
        requestInit: { headers: { authorization: `Bearer ${person.token}` } },
      },
    ),
  );
});

afterAll(async () => {
  await client?.close();
  if (mcp) {
    mcp.closeAllConnections();
    await new Promise((resolve) => mcp.close(resolve));
  }
  await api?.close();
  for (const table of [
    "context_cache",
    "task_commits",
    "task_pull_requests",
    "commits",
    "pull_requests",
    "project_events",
    "technical_decisions",
    "requirements",
    "document_versions",
    "documents",
    "task_versions",
    "tasks",
    "milestones",
    "repository_integrations",
    "repositories",
    "api_tokens",
    "audit_log",
    "project_members",
    "projects",
    "context_versions",
    "organization_members",
  ]) {
    await owner`delete from ${owner(table)} where organization_id = ${org}`;
  }
  await owner`delete from organizations where id = ${org}`;
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

async function viaMcp(name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { text: string }[];
  };
  return { isError: result.isError === true, body: JSON.parse(result.content[0]?.text ?? "null") };
}

const viaRest = (url: string, as: "session" | "token" = "token") =>
  api.inject({
    method: "GET",
    url,
    ...(as === "token"
      ? { headers: { authorization: `Bearer ${person.token}` } }
      : { cookies: { pip_session: person.cookie } }),
  });

/** Each REST route with the MCP tool and arguments it stands for. */
function cases() {
  const p = `/api/projects/${project}/context`;
  return [
    {
      route: "getContextOverview",
      tool: "get_project_overview",
      url: `${p}/overview`,
      args: { project_id: project },
    },
    {
      route: "getContextRepository",
      tool: "get_repository_context",
      url: `${p}/repositories/${repoApi}?include_content=true`,
      args: { repository_id: repoApi, include_content: true },
    },
    {
      route: "getContextTasks",
      tool: "get_project_tasks",
      url: `${p}/tasks?status=in_progress&status=todo&query=retry&limit=5`,
      args: { project_id: project, status: ["in_progress", "todo"], query: "retry", limit: 5 },
    },
    {
      route: "getContextActivity",
      tool: "get_recent_activity",
      url: `${p}/activity?limit=10&repository_id=${repoApi}`,
      args: { project_id: project, limit: 10, repository_id: repoApi },
    },
    {
      route: "getContextRequirements",
      tool: "get_project_requirements",
      url: `${p}/requirements?task_id=${ids.task}`,
      args: { project_id: project, task_id: ids.task },
    },
    {
      route: "getContextDecisions",
      tool: "get_technical_decisions",
      url: `${p}/decisions?query=postgresql&include_superseded=false`,
      args: { project_id: project, query: "postgresql", include_superseded: false },
    },
    {
      route: "getContextDocument",
      tool: "get_document",
      url: `${p}/documents/${ids.document}`,
      args: { document_id: ids.document },
    },
    {
      route: "getContextDocumentByPath",
      tool: "get_document",
      url: `${p}/documents?path=CLAUDE.md&repository_id=${repoApi}`,
      args: { project_id: project, path: "CLAUDE.md", repository_id: repoApi },
    },
    {
      route: "getContextRelated",
      tool: "get_related_entities",
      url: `${p}/related/task/${ids.task}`,
      args: { entity_type: "task", entity_id: ids.task },
    },
  ];
}

describe("same inputs, same payload through REST and MCP (FR-8.4, NFR-11)", () => {
  it("every context route and every read tool has a case", () => {
    expect(
      cases()
        .map((c) => c.route)
        .sort(),
    ).toEqual(CONTEXT_ROUTES.map((r) => r.operationId).sort());
    expect([...new Set(cases().map((c) => c.tool))].sort()).toEqual([...MCP_READ_TOOL_NAMES].sort());
  });

  // Named at collection time; built in the test, once the seeded ids exist.
  for (const { route: name, tool: toolName } of cases()) {
    it(`${name} equals ${toolName}, with a token and with a session, and matches its schema`, async () => {
      const c = cases().find((x) => x.route === name) as ReturnType<typeof cases>[number];
      const tool = await viaMcp(c.tool, c.args);
      expect(tool.isError, JSON.stringify(tool.body)).toBe(false);
      const byToken = await viaRest(c.url);
      expect(byToken.statusCode, byToken.body).toBe(200);
      expect(byToken.json()).toEqual(tool.body);
      const bySession = await viaRest(c.url, "session");
      expect(bySession.statusCode, bySession.body).toBe(200);
      expect(bySession.json()).toEqual(tool.body);
      // Not empty answers: the seeded records are there.
      expect(JSON.stringify(tool.body).length).toBeGreaterThan(50);
      const route = CONTEXT_ROUTES.find((r) => r.operationId === c.route);
      const schema = route?.responses[200] as z.ZodType;
      // The schema neither misses a field (strict parse) nor drops one (equal after parsing).
      expect(schema.parse(byToken.json())).toEqual(byToken.json());
    });
  }
});

describe("refusals match too", () => {
  it("an entity of another project is not found through this project's routes", async () => {
    const p = `/api/projects/${project}/context`;
    for (const url of [
      `${p}/repositories/${otherRepo}`,
      `${p}/documents/${ids.otherDocument}`,
      `${p}/related/task/${ids.otherTask}`,
    ]) {
      for (const as of ["token", "session"] as const) {
        const res = await viaRest(url, as);
        expect(res.statusCode, `${url} ${as}`).toBe(404);
      }
    }
    // Through MCP the same entities are found: no project is named there.
    expect((await viaMcp("get_document", { document_id: ids.otherDocument })).isError).toBe(false);
  });

  it("an unknown project is 404 and not_found", async () => {
    const unknown = randomUUID();
    expect((await viaRest(`/api/projects/${unknown}/context/overview`)).statusCode).toBe(404);
    expect((await viaMcp("get_project_overview", { project_id: unknown })).body.error).toBe("not_found");
  });

  it("a path in two repositories is 409 ambiguous, as MCP says ambiguous", async () => {
    const res = await viaRest(`/api/projects/${project}/context/documents?path=README.md`);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("ambiguous");
    expect((await viaMcp("get_document", { project_id: project, path: "README.md" })).body.error).toBe(
      "ambiguous",
    );
  });

  it("invalid arguments are 400 validation_failed", async () => {
    const res = await viaRest(`/api/projects/${project}/context/tasks?limit=1000`);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("validation_failed");
  });

  it("without a session or token it is 401", async () => {
    const res = await api.inject({ method: "GET", url: `/api/projects/${project}/context/overview` });
    expect(res.statusCode).toBe(401);
  });
});
