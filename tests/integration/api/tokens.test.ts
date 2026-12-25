// Personal API tokens (T-062, FR-8.5, NFR-17, OQ-137) against real PostgreSQL: create, list, revoke, audited;
// a token authenticates REST and MCP until it is revoked, and the next request after revocation is refused; a
// token stays in its organization and scopes; account routes need a session.
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { type AuthConfig, buildServer, CaptureMailer } from "@pip/api/server";
import { createDatabase, createSql, resolveApiToken } from "@pip/db";
import { buildMcpServer } from "@pip/mcp/server";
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

let app: FastifyInstance;
let mcp: ReturnType<typeof buildMcpServer>;
let mcpUrl: string;

beforeAll(async () => {
  await owner`delete from auth_rate_limits`;
  app = buildServer({ checks: {}, auth: { db, config, mailer: new CaptureMailer({ log: () => {} }) } });
  mcp = buildMcpServer({ db, resolveToken: (presented) => resolveApiToken(db, presented) });
  await new Promise<void>((resolve) => mcp.listen(0, "127.0.0.1", resolve));
  mcpUrl = `http://127.0.0.1:${(mcp.address() as AddressInfo).port}/mcp`;
});

afterAll(async () => {
  await app.close();
  await new Promise((resolve) => mcp.close(resolve));
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

interface Account {
  userId: string;
  orgId: string;
  cookie: string;
}

async function signUp(name: string): Promise<Account> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up",
    payload: {
      name,
      email: `user-${randomUUID()}@example.test`,
      password: "correct horse battery",
      organization_name: `Org ${randomUUID().slice(0, 8)}`,
    },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json();
  return {
    userId: body.user.id,
    orgId: body.memberships[0].organization.id,
    cookie: res.cookies.find((c) => c.name === "pip_session")?.value as string,
  };
}

type Method = "GET" | "POST" | "PATCH" | "DELETE";
const withSession = (method: Method, url: string, cookie: string, payload?: object) =>
  app.inject({ method, url, cookies: { pip_session: cookie }, ...(payload ? { payload } : {}) });
const withToken = (method: Method, url: string, token: string, payload?: object) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
/** An MCP `initialize` request (T-063); 200 once the token is accepted. */
const mcpCall = (token?: string) =>
  fetch(mcpUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "tokens-test", version: "0" },
      },
    }),
  });

async function createToken(by: Account, body: object = {}) {
  const res = await withSession("POST", "/api/tokens", by.cookie, {
    organization_id: by.orgId,
    name: "Agent",
    ...body,
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; token: string; hint: string; scopes: string[] };
}

describe("API tokens (T-062)", () => {
  it("creates a token shown once, lists it without the secret, and audits creation", async () => {
    const a = await signUp("Ada");
    const created = await createToken(a, { name: "Claude Code", scopes: ["read", "write", "read"] });
    expect(created.token).toMatch(/^pip_pat_/);
    expect(created).toMatchObject({ name: "Claude Code", scopes: ["read", "write"], revoked_at: null });
    expect(created.hint).toBe(`pip_pat_…${created.token.slice(-4)}`);

    const listed = await withSession("GET", `/api/tokens?organization_id=${a.orgId}`, a.cookie);
    expect(listed.statusCode).toBe(200);
    expect(listed.json().items).toHaveLength(1);
    expect(listed.json().items[0]).not.toHaveProperty("token");
    expect(JSON.stringify(listed.json())).not.toContain(created.token);

    const audit = await owner`select action, actor_id, organization_id, after from audit_log
      where target_id = ${created.id}`;
    expect(audit).toEqual([
      {
        action: "api_token.created",
        actor_id: a.userId,
        organization_id: a.orgId,
        after: expect.objectContaining({
          name: "Claude Code",
          hint: created.hint,
          scopes: ["read", "write"],
        }),
      },
    ]);
  });

  it("authenticates REST and MCP, and refuses both on the very next request after revocation", async () => {
    const a = await signUp("Ada");
    const { id, token } = await createToken(a);
    const projects = `/api/projects?organization_id=${a.orgId}`;

    expect((await withToken("GET", projects, token)).statusCode).toBe(200);
    expect((await mcpCall(token)).status).toBe(200);

    expect((await withSession("DELETE", `/api/tokens/${id}`, a.cookie)).statusCode).toBe(204);

    const refused = await withToken("GET", projects, token);
    expect(refused.statusCode).toBe(401);
    expect(refused.json().error).toBe("unauthorized");
    expect((await mcpCall(token)).status).toBe(401);

    const audit = await owner`select action, actor_id, before, after from audit_log
      where target_id = ${id} order by created_at`;
    expect(audit.map((r) => r.action)).toEqual(["api_token.created", "api_token.revoked"]);
    expect(audit[1]).toMatchObject({ actor_id: a.userId, before: { revoked_at: null } });
    expect(audit[1]?.after.revoked_at).toEqual(expect.any(String));

    // Revoking again changes nothing and audits nothing more.
    expect((await withSession("DELETE", `/api/tokens/${id}`, a.cookie)).statusCode).toBe(204);
    expect((await owner`select 1 from audit_log where target_id = ${id}`).length).toBe(2);
    const listed = await withSession("GET", `/api/tokens?organization_id=${a.orgId}`, a.cookie);
    expect(listed.json().items[0].revoked_at).toEqual(expect.any(String));
  });

  it("refuses an unknown, malformed or missing token on REST and MCP", async () => {
    const a = await signUp("Ada");
    const projects = `/api/projects?organization_id=${a.orgId}`;
    expect((await withToken("GET", projects, "pip_pat_nope")).statusCode).toBe(401);
    const malformed = await app.inject({
      method: "GET",
      url: projects,
      headers: { authorization: "Token x" },
    });
    expect(malformed.statusCode).toBe(401);
    expect((await mcpCall()).status).toBe(401);
    expect((await mcpCall("pip_pat_nope")).status).toBe(401);
  });

  it("refuses an expired token and a token whose user is suspended", async () => {
    const a = await signUp("Ada");
    const { id, token } = await createToken(a);
    const projects = `/api/projects?organization_id=${a.orgId}`;
    await owner`update api_tokens set expires_at = now() - interval '1 second' where id = ${id}`;
    expect((await withToken("GET", projects, token)).statusCode).toBe(401);

    const b = await signUp("Bea");
    const second = await createToken(b);
    await owner`update organization_members set status = 'suspended'
      where organization_id = ${b.orgId} and user_id = ${b.userId}`;
    expect(
      (await withToken("GET", `/api/projects?organization_id=${b.orgId}`, second.token)).statusCode,
    ).toBe(401);
    expect((await mcpCall(second.token)).status).toBe(401);
  });

  it("stays in its organization: another organization of the same user is not found", async () => {
    const a = await signUp("Ada");
    const other = await withSession("POST", "/api/organizations", a.cookie, {
      name: `Second ${randomUUID()}`,
    });
    expect(other.statusCode).toBe(201);
    const otherOrgId = other.json().id;
    const project = await withSession("POST", "/api/projects", a.cookie, {
      organization_id: otherOrgId,
      name: "Elsewhere",
    });
    expect(project.statusCode).toBe(201);

    const { token } = await createToken(a);
    expect((await withToken("GET", `/api/organizations/${otherOrgId}`, token)).statusCode).toBe(404);
    expect((await withToken("GET", `/api/projects/${project.json().id}`, token)).statusCode).toBe(404);
    expect((await withToken("GET", `/api/organizations/${a.orgId}`, token)).statusCode).toBe(200);
  });

  it("limits a read token to GET routes and lets a write token write", async () => {
    const a = await signUp("Ada");
    const read = await createToken(a, { scopes: ["read"] });
    const write = await createToken(a, { scopes: ["read", "write"] });
    const body = { organization_id: a.orgId, name: "By agent" };

    const refused = await withToken("POST", "/api/projects", read.token, body);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().message).toMatch(/read-only/);
    expect((await withToken("POST", "/api/projects", write.token, body)).statusCode).toBe(201);
  });

  it("needs a session for account routes: tokens, invitations, sign-out, new organizations", async () => {
    const a = await signUp("Ada");
    const { id, token } = await createToken(a, { scopes: ["read", "write"] });
    for (const [method, url] of [
      ["GET", `/api/tokens?organization_id=${a.orgId}`],
      ["POST", "/api/tokens"],
      ["DELETE", `/api/tokens/${id}`],
      ["POST", "/api/organizations"],
      ["GET", "/api/auth/session"],
    ] as const) {
      const res = await withToken(method, url, token, method === "GET" ? undefined : { name: "x" });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
  });

  it("does not show or revoke another user's tokens", async () => {
    const a = await signUp("Ada");
    const b = await signUp("Bea");
    await owner`insert into organization_members (organization_id, user_id, role, status)
      values (${a.orgId}, ${b.userId}, 'member', 'active')`;
    const mine = await createToken(a);

    const listed = await withSession("GET", `/api/tokens?organization_id=${a.orgId}`, b.cookie);
    expect(listed.json().items).toEqual([]);
    expect((await withSession("DELETE", `/api/tokens/${mine.id}`, b.cookie)).statusCode).toBe(404);
    expect((await withToken("GET", `/api/organizations/${a.orgId}`, mine.token)).statusCode).toBe(200);

    // Not a member of the organization at all.
    const c = await signUp("Cy");
    expect((await withSession("GET", `/api/tokens?organization_id=${a.orgId}`, c.cookie)).statusCode).toBe(
      404,
    );
    const create = await withSession("POST", "/api/tokens", c.cookie, {
      organization_id: a.orgId,
      name: "x",
    });
    expect(create.statusCode).toBe(404);
  });

  it("validates the body: scopes, name and an expiry in the future", async () => {
    const a = await signUp("Ada");
    for (const body of [
      { name: "" },
      { scopes: [] },
      { scopes: ["admin"] },
      { expires_at: "2020-01-01T00:00:00Z" },
    ]) {
      const res = await withSession("POST", "/api/tokens", a.cookie, {
        organization_id: a.orgId,
        name: "x",
        ...body,
      });
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
    }
    const defaults = await createToken(a, { expires_at: "2099-01-01T00:00:00Z" });
    expect(defaults).toMatchObject({ scopes: ["read"], expires_at: "2099-01-01T00:00:00.000Z" });
  });
});
