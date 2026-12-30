// Cross-organization sharing and the client portal (T-082, FR-10.3, FR-10.4, FR-6.5, BR-014, BR-015, AC-23,
// AC-27, AC-28; OQ-052, OQ-166 – OQ-169) against real PostgreSQL. A share needs an explicit, audited grant by the
// project's owner, admin or manager; the client portal shows the overview, milestones, deliverables, upcoming work,
// approvals asked of the client, change requests, release notes and shared documents, as far as the share's flags
// go, and nothing internal; the share-scoped RLS branch hides everything else even from a direct query; revoking
// stops REST, SSE and token access on the next request, and MCP never serves a shared project.
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type AuthConfig, buildServer, CaptureMailer } from "@pip/api/server";
import type { ProjectChangeNotice } from "@pip/contracts";
import {
  createApiToken,
  createDatabase,
  createSql,
  notifyProjectChange,
  resolveApiToken,
  withShare,
  withTenant,
} from "@pip/db";
import { buildMcpServer } from "@pip/mcp/server";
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
const PASSWORD = "correct horse battery";

let app: FastifyInstance;
let base: string;
let mcp: ReturnType<typeof buildMcpServer>;
let mcpUrl: URL;
const aborts: AbortController[] = [];
const mcpClients: Client[] = [];

beforeAll(async () => {
  await owner`delete from auth_rate_limits`;
  app = buildServer({
    checks: {},
    auth: { db, config, mailer: new CaptureMailer({ log: () => {} }) },
    realtime: { sql: appSql, heartbeatMs: 150 },
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  mcp = buildMcpServer({ db, resolveToken: (presented) => resolveApiToken(db, presented) });
  await new Promise<void>((resolve) => mcp.listen(0, "127.0.0.1", resolve));
  mcpUrl = new URL(`http://127.0.0.1:${(mcp.address() as AddressInfo).port}/mcp`);
});

afterAll(async () => {
  for (const a of aborts) a.abort();
  for (const c of mcpClients) await c.close().catch(() => {});
  if (mcp) await new Promise((resolve) => mcp.close(resolve));
  await app.close();
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

type Res = Awaited<ReturnType<FastifyInstance["inject"]>>;
const sessionCookie = (res: Res) => res.cookies.find((c) => c.name === "pip_session")?.value;

interface Account {
  userId: string;
  orgId: string;
  orgSlug: string;
  cookie: string;
}

async function signUp(name: string): Promise<Account> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up",
    payload: {
      name,
      email: `user-${randomUUID()}@example.test`,
      password: PASSWORD,
      organization_name: `${name} Co ${randomUUID().slice(0, 6)}`,
    },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json();
  return {
    userId: body.user.id,
    orgId: body.memberships[0].organization.id,
    orgSlug: body.memberships[0].organization.slug,
    cookie: sessionCookie(res) as string,
  };
}

function call(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  auth?: { cookie?: string; bearer?: string },
  payload?: object,
) {
  return app.inject({
    method,
    url,
    headers: auth?.bearer ? { authorization: `Bearer ${auth.bearer}` } : {},
    ...(auth?.cookie ? { cookies: { pip_session: auth.cookie } } : {}),
    ...(payload ? { payload } : {}),
  });
}
const as = (a: Account) => ({ cookie: a.cookie });

/** Acme's project with internal and client-facing records; Globex is the client; Initech an outsider. */
async function world() {
  const o = await signUp("Olive Owner");
  const [mgr, dev, client, outsider] = await Promise.all([
    signUp("Mia Manager"),
    signUp("Dev Developer"),
    signUp("Cleo Client"),
    signUp("Ian Outsider"),
  ]);
  const acme = o.orgId;
  for (const who of [mgr, dev]) {
    await owner`insert into organization_members (organization_id, user_id, role, status)
      values (${acme}, ${who.userId}, 'member', 'active')`;
  }
  const res = await call("POST", "/api/projects", as(o), {
    organization_id: acme,
    name: "Checkout",
    description: "Card checkout for Globex",
    visibility: "members",
  });
  expect(res.statusCode).toBe(201);
  const projectId = res.json().id as string;
  await owner`insert into project_members (organization_id, project_id, user_id, role)
    values (${acme}, ${projectId}, ${mgr.userId}, 'manager'), (${acme}, ${projectId}, ${dev.userId}, 'developer')`;

  const [m1] =
    await owner`insert into milestones (organization_id, project_id, name, status, target_date, position)
    values (${acme}, ${projectId}, 'Beta', 'completed', '2026-11-30', 0) returning id`;
  const [m2] =
    await owner`insert into milestones (organization_id, project_id, name, status, target_date, position)
    values (${acme}, ${projectId}, 'Launch', 'active', '2027-02-01', 1) returning id`;
  const [done] = await owner`insert into tasks (organization_id, project_id, title, status, milestone_id)
    values (${acme}, ${projectId}, 'Card form', 'done', ${m1?.id}) returning id`;
  const [open] =
    await owner`insert into tasks (organization_id, project_id, title, status, milestone_id, due_date)
    values (${acme}, ${projectId}, 'Retry declined cards', 'in_progress', ${m2?.id}, '2027-01-15') returning id`;
  const [sharedDoc] = await owner`insert into documents (organization_id, project_id, title, type, visibility,
      content) values (${acme}, ${projectId}, 'Release plan', 'overview', 'shared', '# Plan') returning id`;
  const [internalDoc] =
    await owner`insert into documents (organization_id, project_id, title, type, visibility,
      content) values (${acme}, ${projectId}, 'Runbook', 'deployment', 'project', 'secret ops') returning id`;
  await owner`insert into documents (organization_id, project_id, title, type, visibility, content, created_by)
    values (${acme}, ${projectId}, 'My notes', 'custom', 'private', 'mine', ${o.userId})`;
  const [cr] =
    await owner`insert into change_requests (organization_id, project_id, code, title, reason, status)
    values (${acme}, ${projectId}, 'CR-1', 'Add Apple Pay', 'Asked by Globex', 'submitted') returning id`;
  await owner`insert into change_requests (organization_id, project_id, code, title, status)
    values (${acme}, ${projectId}, 'CR-2', 'Internal draft', 'draft')`;
  await owner`insert into approvals (organization_id, project_id, entity_type, entity_id, approval_type, status)
    values (${acme}, ${projectId}, 'change_request', ${cr?.id}, 'client', 'pending'),
           (${acme}, ${projectId}, 'change_request', ${cr?.id}, 'internal', 'pending')`;
  const [repo] =
    await owner`insert into repositories (organization_id, project_id, provider, external_id, url,
      default_branch) values (${acme}, ${projectId}, 'github', ${`acme/checkout-${randomUUID().slice(0, 6)}`},
      'https://github.com/acme/checkout', 'main') returning id`;
  await owner`insert into releases (organization_id, project_id, repository_id, tag, name, published_at)
    values (${acme}, ${projectId}, ${repo?.id}, 'v1.0.0', 'First release', now())`;
  await owner`insert into commits (organization_id, project_id, repository_id, sha, message, author_name,
      committed_at) values (${acme}, ${projectId}, ${repo?.id}, ${randomBytes(20).toString("hex")}, 'internal',
      'Dev', now())`;
  await owner`insert into pull_requests (organization_id, project_id, repository_id, number, title, head_branch,
      base_branch, status, url) values (${acme}, ${projectId}, ${repo?.id}, 1, 'internal', 'x', 'main', 'open',
      'https://example.test/pr/1')`;
  await owner`insert into requirements (organization_id, project_id, code, title) values
    (${acme}, ${projectId}, 'REQ-1', 'Internal requirement')`;

  return {
    o,
    mgr,
    dev,
    client,
    outsider,
    acme,
    projectId,
    ids: {
      done: done?.id as string,
      open: open?.id as string,
      sharedDoc: sharedDoc?.id as string,
      internalDoc: internalDoc?.id as string,
      cr: cr?.id as string,
    },
  };
}

type World = Awaited<ReturnType<typeof world>>;
const sharesUrl = (w: World, extra = "") => `/api/projects/${w.projectId}/shares${extra}`;
const portalUrl = (w: World, extra = "") => `/api/portal/projects/${w.projectId}${extra}`;

async function share(w: World, permissions: string[], by: Account = w.mgr) {
  const res = await call("POST", sharesUrl(w), as(by), { organization_slug: w.client.orgSlug, permissions });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; permissions: string[] };
}

describe("granting a share (AC-27, FR-10.3, FR-10.4)", () => {
  it("needs project.manage; the client and outsiders cannot even see the project", async () => {
    const w = await world();
    const body = { organization_slug: w.client.orgSlug, permissions: ["task_visibility"] };
    expect((await call("POST", sharesUrl(w), as(w.dev), body)).statusCode).toBe(403);
    expect((await call("GET", sharesUrl(w), as(w.dev))).statusCode).toBe(403);
    expect((await call("POST", sharesUrl(w), as(w.client), body)).statusCode).toBe(404);
    expect((await call("POST", sharesUrl(w), as(w.outsider), body)).statusCode).toBe(404);
    // No share yet: the portal knows nothing of the project.
    expect((await call("GET", portalUrl(w), as(w.client))).statusCode).toBe(404);
  });

  it("is explicit: the manager names the organization and its permissions; audited", async () => {
    const w = await world();
    const created = await share(w, ["document_visibility", "task_visibility", "task_visibility"]);
    expect(created).toMatchObject({
      project_id: w.projectId,
      shared_with: { id: w.client.orgId },
      permissions: ["task_visibility", "document_visibility"],
      created_by: { id: w.mgr.userId, name: "Mia Manager" },
      revoked_at: null,
    });
    const [audit] = await owner`select action, actor_id, after from audit_log
      where target_id = ${created.id} and action = 'project_share.created'`;
    expect(audit).toMatchObject({ actor_id: w.mgr.userId });
    expect(audit?.after).toMatchObject({ shared_with_organization_id: w.client.orgId });

    const list = (await call("GET", sharesUrl(w), as(w.o))).json().items;
    expect(list.map((s: { id: string }) => s.id)).toEqual([created.id]);
  });

  it("refuses a second live share, the project's own organization, an unknown slug and no flags", async () => {
    const w = await world();
    await share(w, ["task_visibility"]);
    const again = await call("POST", sharesUrl(w), as(w.mgr), {
      organization_slug: w.client.orgSlug,
      permissions: ["comment"],
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("already_shared");
    const own = await call("POST", sharesUrl(w), as(w.mgr), {
      organization_slug: w.o.orgSlug,
      permissions: ["task_visibility"],
    });
    expect(own.statusCode).toBe(400);
    const unknown = await call("POST", sharesUrl(w), as(w.mgr), {
      organization_slug: `nobody-${randomUUID().slice(0, 8)}`,
      permissions: ["task_visibility"],
    });
    expect(unknown.statusCode).toBe(404);
    const none = await call("POST", sharesUrl(w), as(w.mgr), {
      organization_slug: w.outsider.orgSlug,
      permissions: [],
    });
    expect(none.statusCode).toBe(400);
  });
});

describe("the client portal (AC-23, FR-6.5, BR-014)", () => {
  it("lists the shared project for the client organization only", async () => {
    const w = await world();
    const s = await share(w, ["task_visibility"]);
    const res = await call("GET", `/api/organizations/${w.client.orgId}/shared-projects`, as(w.client));
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toEqual([
      expect.objectContaining({
        share_id: s.id,
        project: { id: w.projectId, name: "Checkout", status: "planned" },
        organization: { id: w.acme, name: expect.any(String) },
        permissions: ["task_visibility"],
      }),
    ]);
    // Another organization's list is not the outsider's to read; their own is empty.
    expect(
      (await call("GET", `/api/organizations/${w.client.orgId}/shared-projects`, as(w.outsider))).statusCode,
    ).toBe(404);
    const theirs = await call(
      "GET",
      `/api/organizations/${w.outsider.orgId}/shared-projects`,
      as(w.outsider),
    );
    expect(theirs.json().items).toEqual([]);
  });

  it("shows overview, milestones, deliverables, upcoming work, client approvals, CRs and releases", async () => {
    const w = await world();
    await share(w, ["task_visibility"]);
    const res = await call("GET", portalUrl(w), as(w.client));
    expect(res.statusCode).toBe(200);
    const p = res.json();
    expect(p.project).toMatchObject({
      id: w.projectId,
      name: "Checkout",
      description: "Card checkout for Globex",
    });
    expect(p.organization.id).toBe(w.acme);
    expect(p.milestones.map((m: { name: string; tasks: object }) => [m.name, m.tasks])).toEqual([
      ["Beta", { total: 1, done: 1 }],
      ["Launch", { total: 1, done: 0 }],
    ]);
    expect(p.completed_tasks.map((t: { id: string }) => t.id)).toEqual([w.ids.done]);
    expect(p.upcoming_tasks.map((t: { id: string }) => t.id)).toEqual([w.ids.open]);
    // Only the approval asked of the client; drafts of change requests stay internal.
    expect(p.pending_approvals).toEqual([
      expect.objectContaining({
        entity_type: "change_request",
        change_request: { id: w.ids.cr, code: "CR-1", title: "Add Apple Pay" },
      }),
    ]);
    expect(p.change_requests.map((c: { code: string }) => c.code)).toEqual(["CR-1"]);
    expect(p.releases).toEqual([expect.objectContaining({ tag: "v1.0.0", name: "First release" })]);
    // Without document_visibility: no document, and the document routes refuse.
    expect(p.document_count).toBe(0);
    expect((await call("GET", portalUrl(w, "/documents"), as(w.client))).statusCode).toBe(403);
    // Nothing internal in the answer: no repository, commit, pull request, requirement or member.
    const text = res.body;
    for (const internal of [
      "acme/checkout",
      "REQ-1",
      "Internal draft",
      "Runbook",
      "Mia Manager",
      "github.com",
    ]) {
      expect(text).not.toContain(internal);
    }
  });

  it("leaves tasks out without task_visibility, and shows only shared documents with document_visibility", async () => {
    const w = await world();
    const s = await share(w, ["document_visibility"]);
    const p = (await call("GET", portalUrl(w), as(w.client))).json();
    expect(p.completed_tasks).toEqual([]);
    expect(p.upcoming_tasks).toEqual([]);
    expect(p.milestones.every((m: { tasks: unknown }) => m.tasks === null)).toBe(true);
    expect(p.document_count).toBe(1);
    const docs = (await call("GET", portalUrl(w, "/documents"), as(w.client))).json().items;
    expect(docs.map((d: { id: string }) => d.id)).toEqual([w.ids.sharedDoc]);
    const doc = await call("GET", portalUrl(w, `/documents/${w.ids.sharedDoc}`), as(w.client));
    expect(doc.json()).toMatchObject({ title: "Release plan", content: "# Plan" });
    expect(
      (await call("GET", portalUrl(w, `/documents/${w.ids.internalDoc}`), as(w.client))).statusCode,
    ).toBe(404);

    // Changing the flags is audited and applies on the next request.
    const changed = await call("PATCH", sharesUrl(w, `/${s.id}`), as(w.mgr), {
      permissions: ["task_visibility"],
    });
    expect(changed.json().permissions).toEqual(["task_visibility"]);
    expect((await call("GET", portalUrl(w, "/documents"), as(w.client))).statusCode).toBe(403);
    const [audit] = await owner`select before, after from audit_log
      where target_id = ${s.id} and action = 'project_share.changed'`;
    expect(audit).toMatchObject({
      before: { permissions: ["document_visibility"] },
      after: { permissions: ["task_visibility"] },
    });
  });

  it("never opens the project's internal routes to the client (BR-014, BR-015)", async () => {
    const w = await world();
    await share(w, ["task_visibility", "document_visibility", "comment", "approval"]);
    for (const url of [
      `/api/projects/${w.projectId}`,
      `/api/projects/${w.projectId}/tasks`,
      `/api/projects/${w.projectId}/activity`,
      `/api/projects/${w.projectId}/documents`,
      `/api/projects/${w.projectId}/requirements`,
      `/api/projects/${w.projectId}/repositories`,
      `/api/projects/${w.projectId}/context/overview`,
      `/api/tasks/${w.ids.open}`,
      `/api/documents/${w.ids.sharedDoc}`,
      `/api/projects?organization_id=${w.acme}`,
      `/api/organizations/${w.acme}`,
    ]) {
      const res = await call("GET", url, as(w.client));
      expect(res.statusCode, url).toBe(404);
    }
  });

  it("the share-scoped RLS branch hides internal tables and every other project, even from a direct query", async () => {
    const w = await world();
    await share(w, ["task_visibility", "document_visibility"]);
    const ctx = { orgId: w.client.orgId, userId: w.client.userId, projectId: w.projectId };
    const counts = await withShare(db, ctx, async (tx) => {
      const n = async (table: string) => {
        // Acme's rows only: the client organization's own rows stay visible to it as always.
        const rows = await tx.execute(
          sql.raw(`select count(*)::int as n from ${table} where organization_id = '${w.acme}'`),
        );
        return (rows[0] as { n: number }).n;
      };
      return {
        projects: await n("projects"),
        tasks: await n("tasks"),
        documents: await n("documents"),
        change_requests: await n("change_requests"),
        approvals: await n("approvals"),
        commits: await n("commits"),
        pull_requests: await n("pull_requests"),
        repositories: await n("repositories"),
        requirements: await n("requirements"),
        project_members: await n("project_members"),
        project_events: await n("project_events"),
        audit_log: await n("audit_log"),
      };
    });
    expect(counts).toEqual({
      projects: 1,
      tasks: 2,
      documents: 1,
      change_requests: 1,
      approvals: 1,
      commits: 0,
      pull_requests: 0,
      repositories: 0,
      requirements: 0,
      project_members: 0,
      project_events: 0,
      audit_log: 0,
    });
    // Outside `withShare` the client organization sees none of Acme's rows (BR-015).
    const plain = await withTenant(db, { orgId: w.client.orgId, userId: w.client.userId }, (tx) =>
      tx.execute(sql`select count(*)::int as n from tasks where project_id = ${w.projectId}`),
    );
    expect((plain[0] as { n: number }).n).toBe(0);
    // An outsider who sets the share context gets nothing: the share is not theirs.
    const forged = await withShare(
      db,
      { orgId: w.outsider.orgId, userId: w.outsider.userId, projectId: w.projectId },
      (tx) => tx.execute(sql`select count(*)::int as n from projects`),
    );
    expect((forged[0] as { n: number }).n).toBe(0);
  });
});

/** Opens the SSE stream; resolves once the subscription is in place. */
async function subscribe(cookie: string, projectId: string) {
  const abort = new AbortController();
  aborts.push(abort);
  const res = await fetch(`${base}/api/events/stream?project_id=${projectId}`, {
    headers: { cookie: `pip_session=${cookie}` },
    signal: abort.signal,
  });
  const state = { status: res.status, events: [] as string[], ids: [] as string[], ended: false, text: "" };
  if (res.status !== 200) return state;
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        state.text += decoder.decode(value);
        for (const m of state.text.matchAll(/event: (\S+)\ndata: (.*)\n\n/g)) {
          const id = JSON.parse(m[2] as string).entity_id as string;
          if (!state.ids.includes(id)) {
            state.events.push(m[1] as string);
            state.ids.push(id);
          }
        }
      }
    } catch {
      // aborted
    }
    state.ended = true;
  })();
  await waitFor(() => state.text.includes(": connected"));
  return state;
}

async function waitFor(done: () => boolean, ms = 3_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 25));
  }
  return true;
}

const change = (w: World, entity: ProjectChangeNotice["entity_type"], id: string): ProjectChangeNotice =>
  ({
    type:
      entity === "pull_request"
        ? "pull_request.merged"
        : entity === "document"
          ? "document.published"
          : "task.changed",
    entity_type: entity,
    entity_id: id,
    project_id: w.projectId,
    change: "updated",
    occurred_at: new Date().toISOString(),
  }) as ProjectChangeNotice;

const notify = (w: World, notice: ProjectChangeNotice) =>
  withTenant(db, { orgId: w.acme }, (tx) => notifyProjectChange(tx, notice));

describe("revocation (AC-28)", () => {
  it("takes effect on the next REST, SSE and token request; MCP never serves the shared project", async () => {
    const w = await world();
    const s = await share(w, ["task_visibility", "document_visibility"]);
    const issued = await withTenant(db, { orgId: w.client.orgId, userId: w.client.userId }, (tx) =>
      createApiToken(tx, {
        organizationId: w.client.orgId,
        userId: w.client.userId,
        name: "Globex agent",
        scopes: ["read"],
      }),
    );
    const bearer = issued.token.reveal();

    // Live share: REST (session and token) and SSE serve what the share shows.
    expect((await call("GET", portalUrl(w), as(w.client))).statusCode).toBe(200);
    expect((await call("GET", portalUrl(w), { bearer })).statusCode).toBe(200);
    const stream = await subscribe(w.client.cookie, w.projectId);
    expect(stream.status).toBe(200);
    await notify(w, change(w, "pull_request", randomUUID()));
    await notify(w, change(w, "document", w.ids.internalDoc));
    await notify(w, change(w, "task", w.ids.open));
    await notify(w, change(w, "document", w.ids.sharedDoc));
    expect(await waitFor(() => stream.ids.includes(w.ids.sharedDoc))).toBe(true);
    // Internal changes never reach the client: the pull request and the internal document were skipped.
    expect(stream.ids).toEqual([w.ids.open, w.ids.sharedDoc]);

    // MCP serves members of the project's organization only (OQ-169): the client token gets a tool error.
    const client = new Client({ name: "sharing-test", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(mcpUrl, {
        requestInit: { headers: { authorization: `Bearer ${bearer}` } },
      }),
    );
    mcpClients.push(client);
    const overview = (await client.callTool({
      name: "get_project_overview",
      arguments: { project_id: w.projectId },
    })) as { isError?: boolean };
    expect(overview.isError).toBe(true);

    const revoked = await call("DELETE", sharesUrl(w, `/${s.id}`), as(w.o));
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json()).toMatchObject({ revoked_at: expect.any(String), revoked_by: { id: w.o.userId } });

    // The next request of each kind is refused.
    expect((await call("GET", portalUrl(w), as(w.client))).statusCode).toBe(404);
    expect((await call("GET", portalUrl(w), { bearer })).statusCode).toBe(404);
    expect((await call("GET", portalUrl(w, `/documents/${w.ids.sharedDoc}`), as(w.client))).statusCode).toBe(
      404,
    );
    const list = await call("GET", `/api/organizations/${w.client.orgId}/shared-projects`, as(w.client));
    expect(list.json().items).toEqual([]);
    await notify(w, change(w, "task", w.ids.done));
    expect(await waitFor(() => stream.ended)).toBe(true);
    expect(stream.ids).not.toContain(w.ids.done);
    expect((await subscribe(w.client.cookie, w.projectId)).status).toBe(404);
    const after = (await client.callTool({
      name: "get_project_overview",
      arguments: { project_id: w.projectId },
    })) as { isError?: boolean };
    expect(after.isError).toBe(true);

    // Revoking again changes nothing and writes no second entry; the share stays as history.
    expect((await call("DELETE", sharesUrl(w, `/${s.id}`), as(w.o))).statusCode).toBe(200);
    const audits = await owner`select count(*)::int as n from audit_log
      where target_id = ${s.id} and action = 'project_share.revoked'`;
    expect(audits[0]?.n).toBe(1);
    expect(
      (await call("PATCH", sharesUrl(w, `/${s.id}`), as(w.o), { permissions: ["comment"] })).statusCode,
    ).toBe(404);
    const history = (await call("GET", sharesUrl(w), as(w.o))).json().items;
    expect(history).toEqual([expect.objectContaining({ id: s.id, revoked_at: expect.any(String) })]);

    // Sharing again is a new, explicit grant.
    const again = await share(w, ["task_visibility"], w.o);
    expect(again.id).not.toBe(s.id);
    expect((await call("GET", portalUrl(w), as(w.client))).statusCode).toBe(200);
  });

  it("ends with the client's membership: a suspended member of the client organization is refused", async () => {
    const w = await world();
    await share(w, ["task_visibility"]);
    expect((await call("GET", portalUrl(w), as(w.client))).statusCode).toBe(200);
    await owner`update organization_members set status = 'suspended'
      where organization_id = ${w.client.orgId} and user_id = ${w.client.userId}`;
    expect((await call("GET", portalUrl(w), as(w.client))).statusCode).toBe(404);
  });
});
