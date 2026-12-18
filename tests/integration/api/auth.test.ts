// Authentication and sessions (T-030, FR-1.2, OQ-055, OQ-057, OQ-058, OQ-059) against real PostgreSQL.
import { randomBytes, randomUUID } from "node:crypto";
import { type AuthConfig, buildServer } from "@pip/api/server";
import { createDatabase, createSql } from "@pip/db";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = createSql(TEST_OWNER_URL);
const appSql = createSql(TEST_APP_URL);
const { db } = createDatabase(appSql);

const PUBLIC_URL = "http://localhost:3000";
// Generated per run: test values, and nothing secret-looking is committed (Gate 5).
const GITHUB_ACCESS_TOKEN = `gho_${randomUUID()}`;
const baseConfig: AuthConfig = {
  secret: randomBytes(32).toString("hex"),
  publicUrl: PUBLIC_URL,
  secureCookies: false,
  github: { clientId: "gh-client", clientSecret: randomUUID() },
  rateLimit: { windowSeconds: 60, max: 1000 },
};

const servers: FastifyInstance[] = [];
function server(config: Partial<AuthConfig> = {}): FastifyInstance {
  const app = buildServer({ checks: {}, auth: { db, config: { ...baseConfig, ...config } } });
  servers.push(app);
  return app;
}

let app: FastifyInstance;
beforeAll(async () => {
  // Counters outlive a run (the test database is kept); start each run with empty windows.
  await owner`delete from auth_rate_limits`;
  app = server();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await Promise.all(servers.map((s) => s.close()));
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

const email = () => `user-${randomUUID()}@example.test`;
const PASSWORD = "correct horse battery";

function signUp(target: FastifyInstance, body: Record<string, unknown>, remoteAddress?: string) {
  return target.inject({
    method: "POST",
    url: "/api/auth/sign-up",
    payload: { name: "Ada", password: PASSWORD, organization_name: "Acme Robotics", ...body },
    ...(remoteAddress ? { remoteAddress } : {}),
  });
}

function signIn(target: FastifyInstance, body: Record<string, unknown>, remoteAddress?: string) {
  return target.inject({
    method: "POST",
    url: "/api/auth/sign-in",
    payload: body,
    ...(remoteAddress ? { remoteAddress } : {}),
  });
}

type Res = Awaited<ReturnType<FastifyInstance["inject"]>>;
const cookie = (res: Res, name = "pip_session") => res.cookies.find((c) => c.name === name);

function getSession(target: FastifyInstance, value: string | undefined, name = "pip_session") {
  return target.inject({
    method: "GET",
    url: "/api/auth/session",
    cookies: value ? { [name]: value } : {},
  });
}

describe("POST /api/auth/sign-up", () => {
  it("creates user, password account, organization and owner membership, and signs in", async () => {
    const address = email();
    const res = await signUp(app, { email: address });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({
      user: { name: "Ada", email: address, image: null },
      memberships: [{ organization: { name: "Acme Robotics" }, role: "owner", status: "active" }],
    });
    expect(body.memberships[0].organization.slug).toMatch(/^acme-robotics(-[0-9a-f]{4})?$/);

    const [user] = await owner`select id, email_verified from users where email = ${address}`;
    expect(user).toMatchObject({ id: body.user.id, email_verified: false });
    const accounts = await owner`select provider_id, password from accounts where user_id = ${body.user.id}`;
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ provider_id: "credential" });
    expect(accounts[0]?.password).not.toContain(PASSWORD);
    const members = await owner`
      select m.role, m.status, o.name from organization_members m
      join organizations o on o.id = m.organization_id where m.user_id = ${body.user.id}`;
    expect(members).toEqual([{ role: "owner", status: "active", name: "Acme Robotics" }]);
    const sessions = await owner`select 1 from sessions where user_id = ${body.user.id}`;
    expect(sessions).toHaveLength(1);
    expect(cookie(res)).toBeDefined();
  });

  it("writes nothing when a later step of the transaction fails", async () => {
    // Fail the last insert (the owner membership) of one sign-up; user, account and organization must roll back.
    await owner.unsafe(`
      create or replace function test_fail_membership() returns trigger language plpgsql as $$
      begin
        if exists (select 1 from organizations where id = new.organization_id and name = 'Rollback Org') then
          raise exception 'forced failure';
        end if;
        return new;
      end $$;
      create trigger test_fail_membership before insert on organization_members
        for each row execute function test_fail_membership();`);
    const address = email();
    try {
      const res = await signUp(app, { email: address, organization_name: "Rollback Org" });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: "internal", message: "Internal server error" });
    } finally {
      await owner.unsafe(`drop trigger test_fail_membership on organization_members;
        drop function test_fail_membership();`);
    }
    expect(await owner`select 1 from users where email = ${address}`).toHaveLength(0);
    expect(
      await owner`select 1 from accounts a join users u on u.id = a.user_id where u.email = ${address}`,
    ).toHaveLength(0);
    // A rolled-back organization never commits, so the name is never found, whatever earlier runs left.
    expect(await owner`select 1 from organizations where name = 'Rollback Org'`).toHaveLength(0);
    expect(cookie(await signIn(app, { email: address, password: PASSWORD }))).toBeUndefined();
  });

  it("refuses an e-mail that already has an account, whatever its case", async () => {
    const address = email();
    expect((await signUp(app, { email: address })).statusCode).toBe(201);
    const res = await signUp(app, { email: address.toUpperCase() });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "email_taken" });
    expect(cookie(res)).toBeUndefined();
  });

  it("gives each organization its own slug", async () => {
    const a = (await signUp(app, { email: email(), organization_name: "Same Name" })).json();
    const b = (await signUp(app, { email: email(), organization_name: "Same Name" })).json();
    expect(a.memberships[0].organization.slug).not.toBe(b.memberships[0].organization.slug);
  });

  it("validates the body", async () => {
    const res = await signUp(app, { email: "not-an-email", password: "short", organization_name: " " });
    expect(res.statusCode).toBe(400);
    const fields = res.json().issues.map((i: { field: string }) => i.field);
    expect(fields).toEqual(expect.arrayContaining(["body.email", "body.password", "body.organization_name"]));
  });
});

describe("POST /api/auth/sign-in", () => {
  const address = email();
  beforeAll(async () => {
    expect((await signUp(app, { email: address })).statusCode).toBe(201);
  });

  it("signs in with the right password and returns the memberships", async () => {
    const res = await signIn(app, { email: address.toUpperCase(), password: PASSWORD });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ user: { email: address }, memberships: [{ role: "owner" }] });
    const c = cookie(res);
    expect(c).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });
    expect(c?.secure).toBeFalsy();
    expect(c?.maxAge).toBe(7 * 24 * 60 * 60);
  });

  it.each([
    ["wrong password", () => ({ email: address, password: "wrong password!" })],
    ["unknown e-mail", () => ({ email: email(), password: PASSWORD })],
  ])("answers 401 invalid_credentials for a %s", async (_label, body) => {
    const res = await signIn(app, body());
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "invalid_credentials", message: "Wrong e-mail or password" });
    expect(cookie(res)).toBeUndefined();
  });
});

describe("GET /api/auth/session and POST /api/auth/sign-out", () => {
  it("reads the session from the cookie; sign-out deletes the row and the next request is 401", async () => {
    const address = email();
    const signedUp = await signUp(app, { email: address });
    const token = cookie(signedUp)?.value;

    const session = await getSession(app, token);
    expect(session.statusCode).toBe(200);
    expect(session.json()).toMatchObject({ user: { email: address }, memberships: [{ role: "owner" }] });

    const userId = signedUp.json().user.id;
    expect(await owner`select 1 from sessions where user_id = ${userId}`).toHaveLength(1);
    const out = await app.inject({
      method: "POST",
      url: "/api/auth/sign-out",
      cookies: { pip_session: token ?? "" },
    });
    expect(out.statusCode).toBe(204);
    expect(cookie(out)).toMatchObject({ value: "" });
    expect(cookie(out)?.maxAge).toBe(0);
    expect(await owner`select 1 from sessions where user_id = ${userId}`).toHaveLength(0);

    const after = await getSession(app, token);
    expect(after.statusCode).toBe(401);
    expect(after.json()).toMatchObject({ error: "unauthorized" });
  });

  it.each([
    ["no cookie", undefined],
    ["a forged cookie", "forged.token"],
  ])("answers 401 with %s", async (_label, value) => {
    const res = await getSession(app, value);
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: "unauthorized" });
  });

  it("sign-out without a session is 401", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/sign-out" });
    expect(res.statusCode).toBe(401);
  });

  it("an expired session is refused", async () => {
    const res = await signUp(app, { email: email() });
    await owner`update sessions set expires_at = now() - interval '1 second' where user_id = ${res.json().user.id}`;
    expect((await getSession(app, cookie(res)?.value)).statusCode).toBe(401);
  });
});

describe("production cookie", () => {
  it("is __Secure-pip_session, Secure and httpOnly, and still authenticates", async () => {
    const prod = server({ secureCookies: true });
    const res = await signUp(prod, { email: email() });
    expect(res.statusCode).toBe(201);
    const c = cookie(res, "__Secure-pip_session");
    expect(c).toMatchObject({ secure: true, httpOnly: true, sameSite: "Lax" });
    expect(cookie(res)).toBeUndefined();
    expect((await getSession(prod, c?.value, "__Secure-pip_session")).statusCode).toBe(200);
  });
});

describe("rate limit (OQ-058)", () => {
  it("answers 429 rate_limited with Retry-After past the limit, per client address", async () => {
    const limited = server({ rateLimit: { windowSeconds: 60, max: 2 } });
    const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.7`;
    const body = { email: email(), password: "wrong password!" };
    expect((await signIn(limited, body, ip)).statusCode).toBe(401);
    expect((await signIn(limited, body, ip)).statusCode).toBe(401);
    const res = await signIn(limited, body, ip);
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ error: "rate_limited" });
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    expect((await signIn(limited, body, "10.255.255.1")).statusCode).toBe(401);
  });
});

describe("GitHub sign-in (OQ-059)", () => {
  interface GithubUser {
    id: number;
    email: string;
    verified: boolean;
  }

  /** Stubs GitHub's token, user and e-mail endpoints; everything else fails the test. */
  function stubGithub(user: GithubUser) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        const json = (body: unknown) =>
          new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
        if (url.startsWith("https://github.com/login/oauth/access_token")) {
          return json({
            access_token: GITHUB_ACCESS_TOKEN,
            token_type: "bearer",
            scope: "read:user,user:email",
          });
        }
        if (url === "https://api.github.com/user") {
          return json({
            id: user.id,
            login: `octo${user.id}`,
            name: "Octo Cat",
            email: user.email,
            avatar_url: null,
          });
        }
        if (url === "https://api.github.com/user/emails") {
          return json([{ email: user.email, primary: true, verified: user.verified }]);
        }
        throw new Error(`unexpected fetch ${url}`);
      }),
    );
  }

  /** Starts sign-in, then plays GitHub's redirect back to the callback with the state cookie. */
  async function githubRoundTrip(body: Record<string, unknown>) {
    const start = await app.inject({ method: "POST", url: "/api/auth/sign-in/github", payload: body });
    expect(start.statusCode).toBe(200);
    const state = new URL(start.json().url).searchParams.get("state");
    const cookies = Object.fromEntries(start.cookies.map((c) => [c.name, c.value]));
    return app.inject({
      method: "GET",
      url: `/api/auth/callback/github?code=test-code&state=${state}`,
      cookies,
    });
  }

  it("returns GitHub's authorize URL with our callback", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/sign-in/github", payload: {} });
    expect(res.statusCode).toBe(200);
    const url = new URL(res.json().url);
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("gh-client");
    expect(url.searchParams.get("redirect_uri")).toBe(`${PUBLIC_URL}/api/auth/callback/github`);
  });

  it("refuses redirect targets off the site", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/github",
      payload: { callback_path: "//evil.example/x" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("answers 404 when GitHub is not configured", async () => {
    const res = await server({ github: undefined }).inject({
      method: "POST",
      url: "/api/auth/sign-in/github",
      payload: {},
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: "not_found" });
  });

  it("signs up a new GitHub user with the organization named at the start", async () => {
    const gh = { id: Math.floor(Math.random() * 1e9), email: email(), verified: true };
    stubGithub(gh);
    const res = await githubRoundTrip({ organization_name: "Octo Org", callback_path: "/welcome" });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(`${PUBLIC_URL}/welcome`);
    const session = await getSession(app, cookie(res)?.value);
    expect(session.statusCode).toBe(200);
    expect(session.json()).toMatchObject({
      user: { email: gh.email, name: "Octo Cat" },
      memberships: [{ organization: { name: "Octo Org" }, role: "owner", status: "active" }],
    });
    const [account] = await owner`select provider_id, access_token from accounts
      where account_id = ${String(gh.id)}`;
    expect(account?.provider_id).toBe("github");
    expect(account?.access_token).not.toBe(GITHUB_ACCESS_TOKEN);
  });

  it("does not create an account without an organization name", async () => {
    const gh = { id: Math.floor(Math.random() * 1e9), email: email(), verified: true };
    stubGithub(gh);
    const res = await githubRoundTrip({ error_path: "/sign-in" });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toMatch(new RegExp(`^${PUBLIC_URL}/sign-in\\?error=signup_disabled`));
    expect(cookie(res)?.value ?? "").toBe("");
    expect(await owner`select 1 from users where email = ${gh.email}`).toHaveLength(0);
  });

  it("signs an existing GitHub user in again", async () => {
    const gh = { id: Math.floor(Math.random() * 1e9), email: email(), verified: true };
    stubGithub(gh);
    expect((await githubRoundTrip({ organization_name: "Again Org" })).statusCode).toBe(302);
    const again = await githubRoundTrip({});
    expect(again.statusCode).toBe(302);
    expect(again.headers.location).toBe(`${PUBLIC_URL}/`);
    expect((await getSession(app, cookie(again)?.value)).statusCode).toBe(200);
    const orgs = await owner`select 1 from organization_members m join users u on u.id = m.user_id
      where u.email = ${gh.email}`;
    expect(orgs).toHaveLength(1);
  });

  it("does not link GitHub to a password account whose e-mail is unverified", async () => {
    const address = email();
    expect((await signUp(app, { email: address })).statusCode).toBe(201);
    stubGithub({ id: Math.floor(Math.random() * 1e9), email: address, verified: true });
    const res = await githubRoundTrip({});
    expect(res.headers.location).toMatch(new RegExp(`^${PUBLIC_URL}/sign-in\\?error=account_not_linked`));
    const providers = await owner`select a.provider_id from accounts a join users u on u.id = a.user_id
      where u.email = ${address}`;
    expect(providers.map((p) => p.provider_id)).toEqual(["credential"]);
  });
});
