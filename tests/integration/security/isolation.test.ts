// Tenant isolation suite (T-101, NFR-6, NFR-10, FR-10.2, AC-19, AC-26) against real PostgreSQL: two organizations,
// Alpha and Bravo, each with the same kinds of records; Alpha's owner, with a session and with a write API token,
// calls every REST route and every MCP tool with Bravo's ids, streams changes, runs jobs in Alpha's tenant scope
// with Bravo's ids, and reads every tenant table as the app role. Nothing of Bravo comes back, and nothing of
// Bravo changes. A route or tool added later fails the coverage checks until it is listed here.
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type AuthConfig, buildServer, CaptureMailer } from "@pip/api/server";
import { MCP_READ_TOOL_NAMES, MCP_WRITE_TOOL_NAMES, type ProjectChangeNotice, ROUTES } from "@pip/contracts";
import { createDatabase, createSql, notifyProjectChange, resolveApiToken, withTenant } from "@pip/db";
import { buildMcpServer } from "@pip/mcp/server";
import { handleEventJob } from "@pip/worker/processors";
import { JobRefusedError, tenantProcessor } from "@pip/worker/runtime";
import { createSyncJobHandler } from "@pip/worker/sync";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
/** In every name, title and text Bravo writes: a response that holds it leaked. */
const SECRET = `BRAVO-SECRET-${randomUUID().slice(0, 8)}`;
const SHA = "b".repeat(40);

let api: FastifyInstance;
let base: string;
let mcp: ReturnType<typeof buildMcpServer>;
let mcpUrl: URL;
const clients: Client[] = [];

type Org = Awaited<ReturnType<typeof seed>>;
let alpha: Org;
let bravo: Org;

type Res = Awaited<ReturnType<FastifyInstance["inject"]>>;
type As = { cookie?: string; bearer?: string };
const send = (method: string, url: string, as: As, payload?: object, headers: Record<string, string> = {}) =>
  api.inject({
    method: method as "GET",
    url,
    headers: { ...headers, ...(as.bearer ? { authorization: `Bearer ${as.bearer}` } : {}) },
    ...(as.cookie ? { cookies: { pip_session: as.cookie } } : {}),
    ...(payload ? { payload } : {}),
  });
async function ok<T = { id: string } & Record<string, unknown>>(res: Promise<Res>): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json() as T;
}

async function signUp(name: string): Promise<{ org: string; user: string; cookie: string }> {
  const res = await api.inject({
    method: "POST",
    url: "/api/auth/sign-up",
    payload: {
      name,
      email: `${name.toLowerCase()}-${randomUUID()}@example.test`,
      password: "correct horse battery",
      organization_name: `${name} ${randomUUID().slice(0, 8)}`,
    },
  });
  expect(res.statusCode, res.body).toBe(201);
  const body = res.json();
  return {
    org: body.memberships[0].organization.id,
    user: body.user.id,
    cookie: res.cookies.find((c) => c.name === "pip_session")?.value as string,
  };
}

/** The same records for each organization: Bravo's are the ones Alpha must never reach. */
async function seed(name: string, text: string) {
  const who = await signUp(name);
  const as = { cookie: who.cookie };
  const token = await ok(
    send("POST", "/api/tokens", as, {
      organization_id: who.org,
      name: `${text} token`,
      scopes: ["read", "write"],
    }),
  );
  const project = await ok(
    send("POST", "/api/projects", as, {
      organization_id: who.org,
      name: `${text} project`,
      visibility: "members",
    }),
  );
  const p = `/api/projects/${project.id}`;
  const repository = await ok(
    send("POST", `${p}/repositories`, as, {
      provider: "github",
      external_id: `${name.toLowerCase()}-${randomUUID().slice(0, 8)}/api`,
    }),
  );
  const milestone = await ok(send("POST", `${p}/milestones`, as, { name: `${text} milestone` }));
  const task = await ok(send("POST", `${p}/tasks`, as, { title: `${text} task`, description: text }));
  const blocker = await ok(send("POST", `${p}/tasks`, as, { title: `${text} blocker` }));
  await ok(send("POST", `/api/tasks/${task.id}/dependencies`, as, { blocking_task_id: blocker.id }));
  const comment = await ok(send("POST", `/api/tasks/${task.id}/comments`, as, { body: `${text} comment` }));
  const document = await ok(
    send("POST", `${p}/documents`, as, { title: `${text} document`, content: `# ${text}\n\nPrivate.` }),
  );
  const requirement = await ok(
    send("POST", `${p}/requirements`, as, { title: `${text} requirement`, description: text }),
  );
  await ok(send("PUT", `/api/requirements/${requirement.id}/tasks/${task.id}`, as));
  const design = await ok(
    send("POST", `${p}/design-references`, as, {
      title: `${text} design`,
      url: "https://www.figma.com/file/abc",
      requirement_id: requirement.id,
    }),
  );
  const qaResult = await ok(
    send("POST", `${p}/qa-results`, as, {
      title: `${text} test`,
      task_id: task.id,
      requirement_id: requirement.id,
      result: "failed",
      notes: text,
    }),
  );
  // A change request against the requirement, approved first, and an approval asked of a client (T-081).
  await ok(
    send("POST", `/api/requirements/${requirement.id}/versions/1/decision`, as, { decision: "approved" }),
  );
  const changeRequest = await ok(
    send("POST", `${p}/change-requests`, as, {
      requirement_id: requirement.id,
      title: `${text} change`,
      reason: text,
      proposed: { description: text },
      submit: true,
    }),
  );
  const approval = await ok(
    send("POST", `${p}/approvals`, as, {
      entity_type: "change_request",
      entity_id: changeRequest.id,
      approval_type: "client",
    }),
  );
  // A partner organization the project is shared with (T-082): Alpha is not it.
  const partner = await signUp(`${name}Partner`);
  const [partnerOrg] = await owner`select slug from organizations where id = ${partner.org}`;
  const share = await ok(
    send("POST", `${p}/shares`, as, {
      organization_slug: partnerOrg?.slug,
      permissions: ["task_visibility", "document_visibility"],
    }),
  );
  const invitation = await ok(
    send("POST", `/api/organizations/${who.org}/invitations`, as, {
      email: `invitee-${randomUUID()}@example.test`,
      role: "member",
    }),
  );
  // What the sync writes, through the owner: an integration, an event with its conflict, a commit linked to the task.
  const [integration] = await owner`insert into repository_integrations
      (organization_id, project_id, repository_id, adapter_type, adapter_version)
    values (${who.org}, ${project.id}, ${repository.id}, 'markdown', '1.0.0') returning id`;
  const [event] = await owner`insert into project_events
      (organization_id, project_id, repository_id, integration_id, event_type, schema_version, source_type,
       source_name, entity_type, entity_external_id, external_event_id, occurred_at, payload, payload_sha256)
    values (${who.org}, ${project.id}, ${repository.id}, ${integration?.id as string}, 'task.updated', 1, 'repository_adapter',
      'markdown', 'task', 'SEC-1', ${randomUUID()}, now(), jsonb_build_object('title', ${text}::text), ${"0".repeat(64)})
    returning id`;
  const [conflict] = await owner`insert into sync_conflicts
      (organization_id, project_id, event_id, entity_type, entity_external_id, field, reason, incoming, current)
    values (${who.org}, ${project.id}, ${event?.id as string}, 'task', 'SEC-1', 'status', 'not_owner', '"done"'::jsonb,
      to_jsonb(${text}::text)) returning id`;
  const [commit] = await owner`insert into commits
      (organization_id, project_id, repository_id, sha, message, author_name, committed_at)
    values (${who.org}, ${project.id}, ${repository.id}, ${SHA}, ${`${text} commit`}, ${text}, now()) returning id`;
  await owner`insert into task_commits (organization_id, project_id, task_id, commit_id, source)
    values (${who.org}, ${project.id}, ${task.id}, ${commit?.id as string}, 'manual')`;
  const [orgMember] = await owner`select id from organization_members
    where organization_id = ${who.org} and user_id = ${who.user}`;
  const [projectMember] =
    await owner`select id from project_members where project_id = ${project.id} limit 1`;
  return {
    ...who,
    orgMember: orgMember?.id as string,
    projectMember: (projectMember?.id as string | undefined) ?? randomUUID(),
    token: (token as unknown as { token: string }).token,
    tokenId: (token as unknown as { id: string }).id,
    project: project.id as string,
    repository: repository.id as string,
    milestone: milestone.id as string,
    task: task.id as string,
    blocker: blocker.id as string,
    comment: comment.id as string,
    document: document.id as string,
    requirement: requirement.id as string,
    changeRequest: changeRequest.id as string,
    approval: approval.id as string,
    design: design.id as string,
    qaResult: qaResult.id as string,
    share: share.id as string,
    invitation: invitation.id as string,
    integration: integration?.id as string,
    event: event?.id as string,
    conflict: conflict?.id as string,
    commit: commit?.id as string,
  };
}

/** Tables with an `organization_id`: every tenant table. */
async function tenantTables(): Promise<string[]> {
  const rows = await owner`select c.table_name from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public' and c.column_name = 'organization_id' and t.table_type = 'BASE TABLE'
    order by c.table_name`;
  return rows.map((r) => r.table_name as string);
}

/** Bravo's row count in every tenant table, read as the owner (RLS does not apply to it). */
async function bravoCounts(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of await tenantTables()) {
    const [row] =
      await owner`select count(*)::int as n from ${owner(table)} where organization_id = ${bravo.org}`;
    counts[table] = row?.n as number;
  }
  return counts;
}

beforeAll(async () => {
  await owner`delete from auth_rate_limits`;
  api = buildServer({
    checks: {},
    auth: { db, config, mailer: new CaptureMailer({ log: () => {} }) },
    realtime: { sql: appSql, heartbeatMs: 1000 },
    enqueueSync: async () => {},
  });
  await api.listen({ host: "127.0.0.1", port: 0 });
  base = `http://127.0.0.1:${(api.server.address() as AddressInfo).port}`;
  mcp = buildMcpServer({ db, resolveToken: (presented) => resolveApiToken(db, presented) });
  await new Promise<void>((resolve) => mcp.listen(0, "127.0.0.1", resolve));
  mcpUrl = new URL(`http://127.0.0.1:${(mcp.address() as AddressInfo).port}/mcp`);

  alpha = await seed("Alpha", "alpha");
  bravo = await seed("Bravo", SECRET);
});

afterAll(async () => {
  for (const client of clients) await client.close().catch(() => {});
  if (mcp) {
    mcp.closeAllConnections();
    await new Promise((resolve) => mcp.close(resolve));
  }
  api?.server.closeAllConnections();
  await api?.close();
  // Foreign keys between tenant tables: delete what can go, again, until nothing is left.
  const orgs = [alpha?.org, bravo?.org].filter(Boolean) as string[];
  // An approved requirement version is frozen by a trigger, the owner included: skip triggers for this one
  // transaction-local delete (T-081 approves one in the seed).
  await owner.begin(async (t) => {
    await t`set local session_replication_role = replica`;
    await t`delete from requirement_versions where organization_id = any(${orgs})`;
  });
  let tables = await tenantTables();
  for (let pass = 0; pass < 10 && tables.length > 0; pass++) {
    const left: string[] = [];
    for (const table of tables) {
      try {
        await owner`delete from ${owner(table)} where organization_id = any(${orgs})`;
      } catch {
        left.push(table);
      }
    }
    tables = left;
  }
  await owner`delete from organizations where id = any(${orgs})`;
  await owner`delete from users where id = any(${[alpha?.user, bravo?.user].filter(Boolean) as string[]})`;
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

// ── REST ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Routes with no organization data of their own: the caller's account, or a capability in the URL. */
const NOT_TENANT_ROUTES: Record<string, string> = {
  "GET /health": "no data",
  "POST /api/auth/sign-up": "creates the caller's own account and organization",
  "POST /api/auth/sign-in": "the caller's own account",
  "POST /api/auth/sign-in/github": "the caller's own account",
  "POST /api/auth/sign-out": "the caller's own session",
  "GET /api/auth/session": "the caller's own session",
  "POST /api/auth/password/forgot": "the caller's own account",
  "POST /api/auth/password/reset": "the caller's own account, by a reset token",
  "GET /api/invitations/:token": "the invitation's secret token is the capability (OQ-061)",
  "POST /api/invitations/:token/accept": "the invitation's secret token is the capability (OQ-061)",
  "POST /api/invitations/:token/decline": "the invitation's secret token is the capability (OQ-061)",
  "POST /api/organizations": "creates the caller's own organization",
};

/** Each tenant route with Bravo's ids: the path parameters, a query, and a body that passes validation. */
function bravoRequests(): Record<string, { query?: string; body?: object }> {
  const b = bravo;
  return {
    "POST /api/organizations/:orgId/invitations": { body: { email: "x@example.test", role: "member" } },
    "GET /api/organizations/:orgId/invitations": {},
    "POST /api/organizations/:orgId/invitations/:invitationId/resend": {},
    "DELETE /api/organizations/:orgId/invitations/:invitationId": {},
    "GET /api/organizations/:orgId": {},
    "PATCH /api/organizations/:orgId": { body: { name: "Hijacked" } },
    "GET /api/organizations/:orgId/members": {},
    "PATCH /api/organizations/:orgId/members/:memberId": { body: { role: "member" } },
    "DELETE /api/organizations/:orgId/members/:memberId": {},
    "GET /api/projects": { query: `organization_id=${b.org}` },
    "POST /api/projects": { body: { organization_id: b.org, name: "Hijacked" } },
    "GET /api/projects/:projectId": {},
    "PATCH /api/projects/:projectId": { body: { name: "Hijacked" } },
    "GET /api/projects/:projectId/members": {},
    "POST /api/projects/:projectId/members": { body: { user_id: alpha.user, role: "developer" } },
    "PATCH /api/projects/:projectId/members/:memberId": { body: { role: "viewer" } },
    "DELETE /api/projects/:projectId/members/:memberId": {},
    "GET /api/projects/:projectId/repositories": {},
    "POST /api/projects/:projectId/repositories": {
      body: { provider: "github", external_id: "hijack/repo" },
    },
    "PATCH /api/projects/:projectId/repositories/:repositoryId": { body: { default_branch: "hijacked" } },
    "DELETE /api/projects/:projectId/repositories/:repositoryId": {},
    "POST /api/repositories/:repositoryId/sync": { body: { kind: "full" } },
    "GET /api/repositories/:repositoryId/health": {},
    "GET /api/projects/:projectId/tasks": {},
    "GET /api/projects/:projectId/tasks/counts": { query: "group_by=status" },
    "POST /api/projects/:projectId/tasks": { body: { title: "Hijacked" } },
    "GET /api/tasks/:taskId": {},
    "PATCH /api/tasks/:taskId": { body: { title: "Hijacked" } },
    "GET /api/tasks/:taskId/history": {},
    "GET /api/tasks/:taskId/comments": {},
    "POST /api/tasks/:taskId/comments": { body: { body: "Hijacked" } },
    "POST /api/tasks/:taskId/dependencies": { body: { blocking_task_id: b.blocker } },
    "DELETE /api/tasks/:taskId/dependencies/:blockingTaskId": {},
    "POST /api/tasks/:taskId/accept": {},
    "POST /api/comments/:commentId/accept": {},
    "GET /api/tasks/:taskId/links": {},
    "POST /api/tasks/:taskId/links": { body: { type: "commit", repository_id: b.repository, ref: SHA } },
    "DELETE /api/tasks/:taskId/links/:type/:itemId": {},
    "GET /api/tasks/:taskId/implementation-summaries": {},
    "POST /api/tasks/:taskId/implementation-summaries": { body: { summary: "Hijacked" } },
    "GET /api/projects/:projectId/documents": {},
    "POST /api/projects/:projectId/documents": { body: { title: "Hijacked" } },
    "GET /api/documents/:documentId": {},
    "POST /api/documents/:documentId/accept": {},
    "PATCH /api/documents/:documentId": { body: { title: "Hijacked" } },
    "DELETE /api/documents/:documentId": {},
    "GET /api/documents/:documentId/versions": {},
    "GET /api/documents/:documentId/versions/:version": {},
    "GET /api/documents/:documentId/diff": { query: "from=1&to=1" },
    "POST /api/documents/:documentId/versions/:version/restore": {},
    "GET /api/projects/:projectId/requirements": {},
    "POST /api/projects/:projectId/requirements": { body: { title: "Hijacked" } },
    "GET /api/requirements/:requirementId": {},
    "PATCH /api/requirements/:requirementId": { body: { title: "Hijacked" } },
    "GET /api/requirements/:requirementId/versions": {},
    "GET /api/requirements/:requirementId/versions/:version": {},
    "GET /api/requirements/:requirementId/diff": { query: "from=1&to=1" },
    "POST /api/requirements/:requirementId/versions/:version/decision": { body: { decision: "approved" } },
    "PUT /api/requirements/:requirementId/tasks/:taskId": {},
    "DELETE /api/requirements/:requirementId/tasks/:taskId": {},
    "GET /api/requirements/:requirementId/trace": {},
    "PUT /api/requirements/:requirementId/specifications/:documentId": {},
    "DELETE /api/requirements/:requirementId/specifications/:documentId": {},
    "GET /api/tasks/:taskId/requirements": {},
    "GET /api/projects/:projectId/change-requests": {},
    "POST /api/projects/:projectId/change-requests": {
      body: { requirement_id: b.requirement, title: "Hijacked", proposed: { title: "Hijacked" } },
    },
    "GET /api/change-requests/:changeRequestId": {},
    "PATCH /api/change-requests/:changeRequestId": { body: { title: "Hijacked" } },
    "POST /api/change-requests/:changeRequestId/submit": {},
    "POST /api/change-requests/:changeRequestId/withdraw": {},
    "POST /api/change-requests/:changeRequestId/decision": { body: { decision: "approved" } },
    "GET /api/projects/:projectId/approvals": {},
    "POST /api/projects/:projectId/approvals": {
      body: { entity_type: "requirement", entity_id: b.requirement, approval_type: "client" },
    },
    "POST /api/approvals/:approvalId/withdraw": {},
    "GET /api/projects/:projectId/design-references": {},
    "POST /api/projects/:projectId/design-references": {
      body: { title: "Hijacked", url: "https://example.test/x" },
    },
    "GET /api/design-references/:designReferenceId": {},
    "PATCH /api/design-references/:designReferenceId": { body: { title: "Hijacked" } },
    "POST /api/design-references/:designReferenceId/review": {},
    "POST /api/design-references/:designReferenceId/decision": { body: { decision: "approved" } },
    "GET /api/design-references/:designReferenceId/comments": {},
    "POST /api/design-references/:designReferenceId/comments": { body: { body: "Hijacked" } },
    "GET /api/projects/:projectId/qa/queue": {},
    "GET /api/projects/:projectId/qa-results": {},
    "POST /api/projects/:projectId/qa-results": {
      body: { title: "Hijacked", task_id: b.task, result: "passed" },
    },
    "GET /api/qa-results/:qaResultId": {},
    "PATCH /api/qa-results/:qaResultId": { body: { notes: "Hijacked" } },
    "POST /api/qa-results/:qaResultId/bug": { body: {} },
    "GET /api/projects/:projectId/shares": {},
    "POST /api/projects/:projectId/shares": {
      body: { organization_slug: "hijack", permissions: ["task_visibility"] },
    },
    "PATCH /api/projects/:projectId/shares/:shareId": { body: { permissions: ["comment"] } },
    "DELETE /api/projects/:projectId/shares/:shareId": {},
    "GET /api/projects/:projectId/documentation-sources": {},
    "POST /api/projects/:projectId/documentation-sources": {
      body: {
        provider: "notion",
        name: "Handbook",
        token: "ntn_x",
        pages: ["0123456789abcdef0123456789abcdef"],
      },
    },
    "DELETE /api/projects/:projectId/documentation-sources/:sourceId": {},
    "GET /api/projects/:projectId/task-trackers": {},
    "PUT /api/projects/:projectId/task-trackers/:provider": { body: { token: "lin_x" } },
    "DELETE /api/projects/:projectId/task-trackers/:provider": {},
    "PUT /api/projects/:projectId/task-trackers/:provider/webhook": { body: { secret: "x".repeat(16) } },
    "DELETE /api/projects/:projectId/task-trackers/:provider/webhook": {},
    "GET /api/organizations/:orgId/shared-projects": {},
    "GET /api/portal/projects/:projectId": {},
    "GET /api/portal/projects/:projectId/documents": {},
    "GET /api/portal/projects/:projectId/documents/:documentId": {},
    "GET /api/portal/projects/:projectId/requirements": {},
    "GET /api/portal/projects/:projectId/approvals/:approvalId": {},
    "POST /api/portal/projects/:projectId/approvals/:approvalId/decision": { body: { decision: "approved" } },
    "POST /api/portal/projects/:projectId/change-requests": {
      body: { requirement_id: b.requirement, title: "Hijacked" },
    },
    "GET /api/notifications": { query: `organization_id=${b.org}` },
    "POST /api/notifications/read": { body: { organization_id: b.org } },
    "GET /api/notification-settings": { query: `organization_id=${b.org}` },
    "PUT /api/notification-settings": { body: { organization_id: b.org, disabled_kinds: ["qa_failed"] } },
    "GET /api/projects/:projectId/milestones": {},
    "POST /api/projects/:projectId/milestones": { body: { name: "Hijacked" } },
    "PATCH /api/projects/:projectId/milestones/:milestoneId": { body: { name: "Hijacked" } },
    "GET /api/projects/:projectId/schedule": {},
    "GET /api/projects/:projectId/progress": {},
    "GET /api/projects/:projectId/risks": {},
    "GET /api/organizations/:orgId/management": {},
    "GET /api/organizations/:orgId/reports": {},
    "GET /api/projects/:projectId/activity": {},
    "GET /api/projects/:projectId/conflicts": {},
    "POST /api/projects/:projectId/conflicts/:conflictId/resolve": {},
    "GET /api/organizations/:orgId/audit-log": {},
    "GET /api/events/stream": { query: `project_id=${b.project}` },
    "GET /api/projects/:projectId/context/overview": {},
    "GET /api/projects/:projectId/context/repositories/:repositoryId": {},
    "GET /api/projects/:projectId/context/tasks": {},
    "GET /api/projects/:projectId/context/activity": {},
    "GET /api/projects/:projectId/context/requirements": {},
    "GET /api/projects/:projectId/context/decisions": {},
    "GET /api/projects/:projectId/context/documents/:documentId": {},
    "GET /api/projects/:projectId/context/documents": { query: "path=README.md" },
    "GET /api/projects/:projectId/context/related/:entityType/:entityId": {},
    "GET /api/tokens": { query: `organization_id=${b.org}` },
    "POST /api/tokens": { body: { organization_id: b.org, name: "Hijacked" } },
    "DELETE /api/tokens/:tokenId": {},
  };
}

function bravoUrl(path: string, query?: string): string {
  const b = bravo;
  const params: Record<string, string> = {
    orgId: b.org,
    invitationId: b.invitation,
    memberId: b.orgMember,
    projectId: b.project,
    repositoryId: b.repository,
    taskId: b.task,
    blockingTaskId: b.blocker,
    commentId: b.comment,
    type: "commit",
    itemId: b.commit,
    documentId: b.document,
    requirementId: b.requirement,
    changeRequestId: b.changeRequest,
    approvalId: b.approval,
    designReferenceId: b.design,
    qaResultId: b.qaResult,
    shareId: b.share,
    sourceId: randomUUID(),
    provider: "linear",
    version: "1",
    milestoneId: b.milestone,
    conflictId: b.conflict,
    tokenId: b.tokenId,
    entityType: "task",
    entityId: b.task,
  };
  if (path.startsWith("/api/projects/:projectId/members/")) params.memberId = b.projectMember;
  const filled = path.replace(/:([A-Za-z]+)/g, (_, name: string) => {
    const value = params[name];
    if (!value) throw new Error(`no Bravo id for :${name}`);
    return value;
  });
  return query ? `${filled}?${query}` : filled;
}

const routeKey = (r: { method: string; path: string }) => `${r.method} ${r.path}`;

describe("REST: every route with another organization's ids (AC-19, AC-26)", () => {
  it("lists every contract route, as a tenant route or with the reason it is not one", () => {
    const listed = new Set([...Object.keys(bravoRequests()), ...Object.keys(NOT_TENANT_ROUTES)]);
    expect(ROUTES.map(routeKey).filter((k) => !listed.has(k))).toEqual([]);
    expect([...listed].filter((k) => !ROUTES.some((r) => routeKey(r) === k))).toEqual([]);
  });

  for (const credential of ["session", "API token"] as const) {
    it(`answers 404 with a ${credential}, with nothing of the other organization, and changes nothing`, async () => {
      const before = await bravoCounts();
      const as: As = credential === "session" ? { cookie: alpha.cookie } : { bearer: alpha.token };
      const answers: Record<string, number> = {};
      const leaks: string[] = [];
      for (const [key, { query, body }] of Object.entries(bravoRequests())) {
        const [method, path] = key.split(" ") as [string, string];
        const res = await send(
          method,
          bravoUrl(path, query),
          as,
          body,
          method === "GET" ? {} : { "if-match": '"1"' },
        );
        answers[key] = res.statusCode;
        if (res.body.includes(SECRET)) leaks.push(key);
      }
      expect(leaks).toEqual([]);
      // A token is refused on account routes (OQ-137) and on accepting (OQ-146) before any lookup, whatever the
      // id; anything else of Bravo is not found.
      const tokenRefused = new Set([
        "GET /api/tokens",
        "POST /api/tokens",
        "DELETE /api/tokens/:tokenId",
        "POST /api/tasks/:taskId/accept",
        "POST /api/comments/:commentId/accept",
        "POST /api/documents/:documentId/accept",
      ]);
      const expected = Object.fromEntries(
        Object.keys(answers).map((k) => [k, credential === "API token" && tokenRefused.has(k) ? 403 : 404]),
      );
      expect(answers).toEqual(expected);
      expect(await bravoCounts()).toEqual(before);
      const [project] = await owner`select name, version from projects where id = ${bravo.project}`;
      expect(project).toEqual({ name: `${SECRET} project`, version: 1 });
    });
  }

  it("Alpha's own lists hold none of Bravo's records", async () => {
    const as = { cookie: alpha.cookie };
    for (const url of [
      `/api/projects?organization_id=${alpha.org}`,
      `/api/projects/${alpha.project}/tasks`,
      `/api/projects/${alpha.project}/documents`,
      `/api/projects/${alpha.project}/activity`,
      `/api/projects/${alpha.project}/conflicts`,
      `/api/organizations/${alpha.org}/members`,
      `/api/organizations/${alpha.org}/audit-log`,
      `/api/tokens?organization_id=${alpha.org}`,
    ]) {
      const res = await send("GET", url, as);
      expect(res.statusCode, url).toBe(200);
      expect(res.body, url).not.toContain(SECRET);
      expect(res.body, url).not.toContain(bravo.user);
    }
  });

  it("Bravo's entities through Alpha's own project's context routes are not found (T-066)", async () => {
    const p = `/api/projects/${alpha.project}/context`;
    for (const url of [
      `${p}/repositories/${bravo.repository}`,
      `${p}/documents/${bravo.document}`,
      `${p}/related/task/${bravo.task}`,
      `${p}/requirements?task_id=${bravo.task}`,
    ]) {
      for (const as of [{ cookie: alpha.cookie }, { bearer: alpha.token }]) {
        const res = await send("GET", url, as);
        expect(res.body, url).not.toContain(SECRET);
        if (!url.includes("requirements")) expect(res.statusCode, url).toBe(404);
      }
    }
  });

  it("Bravo's token in Alpha's organization finds nothing", async () => {
    const res = await send("GET", `/api/projects/${alpha.project}/tasks`, { bearer: bravo.token });
    expect(res.statusCode).toBe(404);
  });
});

// ── SSE ──────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("SSE: changes stay in their organization (FR-9.14)", () => {
  it("Alpha's stream gets Alpha's change and never Bravo's", async () => {
    const abort = new AbortController();
    const res = await fetch(`${base}/api/events/stream?project_id=${alpha.project}`, {
      headers: { cookie: `pip_session=${alpha.cookie}`, accept: "text/event-stream" },
      signal: abort.signal,
    });
    expect(res.status).toBe(200);
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = "";
    const notice = (projectId: string): ProjectChangeNotice => ({
      type: "task.changed",
      entity_type: "task",
      entity_id: randomUUID(),
      project_id: projectId,
      change: "updated",
      occurred_at: new Date().toISOString(),
    });
    // Give the stream its LISTEN, then Bravo's change first and Alpha's second.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const bravoNotice = notice(bravo.project);
    const alphaNotice = notice(alpha.project);
    await withTenant(db, { orgId: bravo.org, userId: null }, (tx) => notifyProjectChange(tx, bravoNotice));
    await withTenant(db, { orgId: alpha.org, userId: null }, (tx) => notifyProjectChange(tx, alphaNotice));
    while (!text.includes(alphaNotice.entity_id)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    abort.abort();
    expect(text).toContain(alphaNotice.entity_id);
    expect(text).not.toContain(bravoNotice.entity_id);
    expect(text).not.toContain(bravo.project);
  });

  it("a project's change cannot be sent from another organization's scope", async () => {
    await expect(
      withTenant(db, { orgId: alpha.org, userId: null }, (tx) =>
        notifyProjectChange(tx, {
          type: "task.changed",
          entity_type: "task",
          entity_id: randomUUID(),
          project_id: bravo.project,
          change: "updated",
          occurred_at: new Date().toISOString(),
        }),
      ),
    ).rejects.toThrow(/not in the current organization/);
  });
});

// ── MCP ──────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("MCP: every tool with another organization's ids (FR-8.1, FR-8.2)", () => {
  const cases = (): Record<string, Record<string, unknown>> => ({
    get_project_overview: { project_id: bravo.project },
    get_repository_context: { repository_id: bravo.repository },
    get_project_tasks: { project_id: bravo.project },
    get_recent_activity: { project_id: bravo.project },
    get_project_requirements: { project_id: bravo.project },
    get_technical_decisions: { project_id: bravo.project },
    get_document: { document_id: bravo.document },
    get_related_entities: { entity_type: "task", entity_id: bravo.task },
    update_task_status: { task_id: bravo.task, status: "done", note: "Hijacked" },
    add_project_note: { project_id: bravo.project, text: "Hijacked" },
    publish_progress: { project_id: bravo.project, summary: "Hijacked" },
    create_change_request: { requirement_id: bravo.requirement, description: "x", reason: "y", impact: [] },
    submit_implementation_summary: { task_id: bravo.task, summary: "Hijacked", changed_files: [] },
  });

  it("lists every tool", () => {
    expect(Object.keys(cases()).sort()).toEqual([...MCP_READ_TOOL_NAMES, ...MCP_WRITE_TOOL_NAMES].sort());
  });

  it("answers not_found to each, with nothing of the other organization, and changes nothing", async () => {
    const before = await bravoCounts();
    const client = new Client({ name: "isolation-test", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(mcpUrl, {
        requestInit: { headers: { authorization: `Bearer ${alpha.token}` } },
      }),
    );
    clients.push(client);
    const answers: Record<string, string> = {};
    for (const [name, args] of Object.entries(cases())) {
      const result = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: { text: string }[];
      };
      const text = result.content[0]?.text ?? "";
      expect(text, name).not.toContain(SECRET);
      answers[name] = result.isError ? (JSON.parse(text).error as string) : "answered";
    }
    expect(answers).toEqual(Object.fromEntries(Object.keys(cases()).map((name) => [name, "not_found"])));
    expect(await bravoCounts()).toEqual(before);
  });
});

// ── Jobs ─────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("jobs run in their organization only (FR-10.2)", () => {
  /** A BullMQ job as the processor reads it: not its last attempt, so nothing is dead-lettered. */
  const job = (data: Record<string, unknown>) =>
    ({ id: randomUUID(), name: "isolation", data, attemptsMade: 0, opts: { attempts: 3 } }) as never;

  it("an events job of Alpha cannot process Bravo's event", async () => {
    const run = tenantProcessor(db, "events", handleEventJob, () => {});
    await expect(run(job({ organization_id: alpha.org, event_id: bravo.event }))).rejects.toThrow(
      /not found/,
    );
    const results = await owner`select 1 from sync_results where event_id = ${bravo.event}`;
    expect(results).toHaveLength(0);
  });

  it("a sync job of Alpha cannot reach Bravo's integration", async () => {
    let readerAsked = false;
    const handler = createSyncJobHandler(
      async () => {
        readerAsked = true;
        throw new Error("no reader");
      },
      () => {},
    );
    const run = tenantProcessor(db, "sync", handler, () => {});
    const refused = run(job({ organization_id: alpha.org, kind: "full", integration_id: bravo.integration }));
    await expect(refused).rejects.toBeInstanceOf(JobRefusedError);
    await expect(refused).rejects.toThrow(/not found/);
    expect(readerAsked).toBe(false);
  });
});

// ── SQL as the app role ──────────────────────────────────────────────────────────────────────────────────────────

class RollBack extends Error {}

describe("raw SQL as the app role (NFR-6, NFR-10)", () => {
  it("every tenant table has row-level security, and the app role neither owns one nor bypasses it", async () => {
    const tables = await tenantTables();
    const rows =
      await owner`select c.relname, c.relrowsecurity, pg_get_userbyid(c.relowner) as owner from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relname = any(${tables})`;
    expect(rows).toHaveLength(tables.length);
    expect(rows.filter((r) => !r.relrowsecurity).map((r) => r.relname)).toEqual([]);
    expect(rows.filter((r) => r.owner === "pip_app").map((r) => r.relname)).toEqual([]);
    const [role] = await owner`select rolsuper, rolbypassrls from pg_roles where rolname = 'pip_app'`;
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it("Bravo has rows in the tables this suite reads", async () => {
    const counts = await bravoCounts();
    const seeded = Object.keys(counts).filter((t) => (counts[t] ?? 0) > 0);
    expect(seeded).toEqual(
      expect.arrayContaining([
        "api_tokens",
        "audit_log",
        "commits",
        "document_versions",
        "documents",
        "invitations",
        "milestones",
        "organization_members",
        "project_events",
        "projects",
        "repositories",
        "repository_integrations",
        "sync_conflicts",
        "task_comments",
        "task_commits",
        "task_dependencies",
        "task_versions",
        "tasks",
      ]),
    );
  });

  it("in Alpha's scope, no table shows a row of Bravo, and none of its rows can be changed or deleted", async () => {
    const seen: Record<string, number> = {};
    const touched: Record<string, number | "denied"> = {};
    for (const table of await tenantTables()) {
      const t = sql.identifier(table);
      const [row] = await withTenant(db, { orgId: alpha.org, userId: alpha.user }, (tx) =>
        tx.execute(sql`select count(*)::int as n from ${t} where organization_id <> ${alpha.org}`),
      );
      seen[table] = (row as { n: number }).n;
      for (const statement of [
        sql`with c as (update ${t} set organization_id = organization_id where organization_id = ${bravo.org} returning 1) select count(*)::int as n from c`,
        sql`with c as (delete from ${t} where organization_id = ${bravo.org} returning 1) select count(*)::int as n from c`,
      ]) {
        try {
          await withTenant(db, { orgId: alpha.org, userId: alpha.user }, async (tx) => {
            const [changed] = await tx.execute(statement);
            const n = (changed as { n: number }).n;
            if (n > 0) touched[table] = n;
            throw new RollBack();
          });
        } catch (err) {
          if (err instanceof RollBack) continue;
          // No grant for the statement (append-only tables) is a refusal too.
          const cause = (err as { cause?: { code?: string } }).cause;
          if (cause?.code !== "42501") throw err;
        }
      }
    }
    expect(Object.entries(seen).filter(([, n]) => n > 0)).toEqual([]);
    expect(touched).toEqual({});
  });

  it("without a tenant scope the app role sees no tenant row at all", async () => {
    const visible: Record<string, number> = {};
    for (const table of await tenantTables()) {
      const [row] = await appSql`select count(*)::int as n from ${appSql(table)}`;
      if ((row?.n as number) > 0) visible[table] = row?.n as number;
    }
    expect(visible).toEqual({});
  });
});
