// Organization creation (T-120, OQ-078), settings and members (T-031, FR-1.1, FR-1.2, R-03, R-04, OQ-030, OQ-067–OQ-069) against real
// PostgreSQL.
import { randomBytes, randomUUID } from "node:crypto";
import { type AuthConfig, buildServer, CaptureMailer } from "@pip/api/server";
import { createDatabase, createSql } from "@pip/db";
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

beforeAll(async () => {
  await owner`delete from auth_rate_limits`;
  app = buildServer({ checks: {}, auth: { db, config, mailer: new CaptureMailer({ log: () => {} }) } });
});

afterAll(async () => {
  await app.close();
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

type Res = Awaited<ReturnType<FastifyInstance["inject"]>>;
const sessionCookie = (res: Res) => res.cookies.find((c) => c.name === "pip_session")?.value;

interface Account {
  userId: string;
  name: string;
  orgId: string;
  cookie: string;
}

/** Signs up a new user with their own organization (OQ-055); they are its owner. */
async function signUp(name = "Olive Owner", organizationName = "Acme Robotics"): Promise<Account> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up",
    payload: {
      name,
      email: `user-${randomUUID()}@example.test`,
      password: PASSWORD,
      organization_name: organizationName,
    },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json();
  return {
    userId: body.user.id,
    name,
    orgId: body.memberships[0].organization.id,
    cookie: sessionCookie(res) as string,
  };
}

/** Adds `account` to `orgId` directly (as the owner role); returns the membership id. */
async function join(account: Account, orgId: string, role: string, status = "active"): Promise<string> {
  const [row] = await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${orgId}, ${account.userId}, ${role}, ${status}) returning id`;
  return row?.id as string;
}

async function membershipId(account: Account, orgId = account.orgId): Promise<string> {
  const [row] = await owner`select id from organization_members
    where organization_id = ${orgId} and user_id = ${account.userId}`;
  return row?.id as string;
}

/** An organization with an owner, an admin and a member. */
async function team() {
  const o = await signUp("Olive Owner", `Team ${randomUUID().slice(0, 8)}`);
  const a = await signUp("Ada Admin", "Admin Own Org");
  const m = await signUp("Max Member", "Member Own Org");
  const adminId = await join(a, o.orgId, "admin");
  const memberId = await join(m, o.orgId, "member");
  return { o, a, m, orgId: o.orgId, ownerId: await membershipId(o), adminId, memberId };
}

function call(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  cookie?: string,
  payload?: object,
  headers: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers,
    ...(cookie ? { cookies: { pip_session: cookie } } : {}),
    ...(payload ? { payload } : {}),
  });
}

const org = (orgId: string) => `/api/organizations/${orgId}`;
const member = (orgId: string, id: string) => `/api/organizations/${orgId}/members/${id}`;
const patchMember = (by: Account, orgId: string, id: string, body: object) =>
  call("PATCH", member(orgId, id), by.cookie, body);

async function auditFor(targetId: string) {
  return owner`select actor_type, actor_id, action, target_type, before, after, organization_id
    from audit_log where target_id = ${targetId} order by created_at, id`;
}

describe("POST /api/organizations (T-120, OQ-055, OQ-078)", () => {
  const create = (by: Account | undefined, body: object) =>
    call("POST", "/api/organizations", by?.cookie, body);
  const uniqueSlug = () => `t120-${randomUUID().slice(0, 8)}`;

  it("creates the organization with the caller as its only, active owner, and audits it", async () => {
    const u = await signUp("Una User", `Home ${randomUUID().slice(0, 8)}`);
    const res = await create(u, { name: "  Second Venture  " });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({ name: "Second Venture", settings: {}, version: 1 });
    expect(body.slug).toMatch(/^second-venture(-[0-9a-f]{4})?$/);
    expect(Number.isNaN(Date.parse(body.created_at))).toBe(false);

    const members = await owner`select user_id, role, status from organization_members
      where organization_id = ${body.id}`;
    expect(members.map((r) => ({ ...r }))).toEqual([{ user_id: u.userId, role: "owner", status: "active" }]);

    const audit = await auditFor(body.id);
    expect(audit.map((r) => ({ ...r }))).toEqual([
      {
        actor_type: "user",
        actor_id: u.userId,
        action: "organization.created",
        target_type: "organization",
        before: null,
        after: { name: "Second Venture", slug: body.slug },
        organization_id: body.id,
      },
    ]);

    const read = await call("GET", org(body.id), u.cookie);
    expect(read.statusCode).toBe(200);
    expect(read.json().id).toBe(body.id);
    const session = await call("GET", "/api/auth/session", u.cookie);
    expect(
      session.json().memberships.map((m: { organization: { id: string } }) => m.organization.id),
    ).toEqual(expect.arrayContaining([u.orgId, body.id]));
  });

  it("uses an explicit slug as given", async () => {
    const u = await signUp();
    const slug = uniqueSlug();
    const res = await create(u, { name: "Anything", slug });
    expect(res.statusCode).toBe(201);
    expect(res.json().slug).toBe(slug);
  });

  it("suffixes a derived slug that is taken, but refuses a taken explicit slug (409 slug_taken)", async () => {
    const u = await signUp();
    const slug = uniqueSlug();
    expect((await create(u, { name: slug })).json().slug).toBe(slug);
    const derived = await create(u, { name: slug });
    expect(derived.statusCode).toBe(201);
    expect(derived.json().slug).toMatch(new RegExp(`^${slug}-[0-9a-f]{4}$`));

    const [{ n: before } = { n: 0 }] = await owner<
      { n: number }[]
    >`select count(*)::int as n from organizations`;
    const taken = await create(u, { name: "Another", slug });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error).toBe("slug_taken");
    const [{ n: after } = { n: -1 }] = await owner<
      { n: number }[]
    >`select count(*)::int as n from organizations`;
    expect(after).toBe(before);
  });

  it("validates the body (400 validation_failed)", async () => {
    const u = await signUp();
    for (const body of [
      {},
      { name: "  " },
      { name: "x".repeat(101) },
      { name: "Ok", slug: "Not A Slug" },
      {
        name: "Ok",
        slug: "trailing-",
      },
    ]) {
      const res = await create(u, body);
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("validation_failed");
    }
  });

  it("answers 401 without a session and creates nothing", async () => {
    const slug = uniqueSlug();
    const res = await create(undefined, { name: "Nobody's", slug });
    expect(res.statusCode).toBe(401);
    expect(await owner`select id from organizations where slug = ${slug}`).toHaveLength(0);
  });
});

describe("GET/PATCH /api/organizations/:orgId (R-03)", () => {
  it("shows the organization to any active member", async () => {
    const { o, m, orgId } = await team();
    for (const who of [o, m]) {
      const res = await call("GET", org(orgId), who.cookie);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        id: orgId,
        name: expect.stringMatching(/^Team /),
        settings: {},
        version: 1,
      });
      expect(res.json().slug).toMatch(/^team-/);
    }
  });

  it("answers 404 outside the organization or once suspended, 401 without a session", async () => {
    const { m, orgId, memberId } = await team();
    const stranger = await signUp("Sam Stranger", "Elsewhere");
    expect((await call("GET", org(orgId), stranger.cookie)).statusCode).toBe(404);
    expect((await call("GET", org(randomUUID()), stranger.cookie)).statusCode).toBe(404);
    expect((await call("GET", org(orgId))).statusCode).toBe(401);
    await owner`update organization_members set status = 'suspended' where id = ${memberId}`;
    expect((await call("GET", org(orgId), m.cookie)).statusCode).toBe(404);
  });

  it("lets an owner or admin rename and change the slug with If-Match; bumps the version", async () => {
    const { o, a, orgId } = await team();
    const slug = `acme-${randomUUID().slice(0, 8)}`;
    const renamed = await call(
      "PATCH",
      org(orgId),
      o.cookie,
      { name: "Acme Two", slug },
      { "if-match": "1" },
    );
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toMatchObject({ name: "Acme Two", slug, version: 2 });

    const byAdmin = await call("PATCH", org(orgId), a.cookie, { name: "Acme Three" }, { "if-match": '"2"' });
    expect(byAdmin.statusCode).toBe(200);
    expect(byAdmin.json()).toMatchObject({ name: "Acme Three", slug, version: 3 });

    const same = await call("PATCH", org(orgId), a.cookie, { name: "Acme Three" }, { "if-match": "3" });
    expect(same.json().version).toBe(3);
  });

  it("needs If-Match and answers 409 version_conflict with the current record", async () => {
    const { o, orgId } = await team();
    const missing = await call("PATCH", org(orgId), o.cookie, { name: "X" });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().issues).toEqual([expect.objectContaining({ field: "headers.if-match" })]);

    const stale = await call("PATCH", org(orgId), o.cookie, { name: "X" }, { "if-match": "7" });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "version_conflict", current: { id: orgId, version: 1 } });
  });

  it("refuses a slug in use (409 slug_taken), a malformed slug and an empty body", async () => {
    const { o, orgId } = await team();
    const other = await signUp("Oscar Other", `Other ${randomUUID().slice(0, 8)}`);
    const otherSlug = (await call("GET", org(other.orgId), other.cookie)).json().slug;
    const taken = await call("PATCH", org(orgId), o.cookie, { slug: otherSlug }, { "if-match": "1" });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error).toBe("slug_taken");

    for (const body of [{ slug: "Not A Slug" }, { slug: "trailing-" }, {}, { name: "  " }]) {
      const res = await call("PATCH", org(orgId), o.cookie, body, { "if-match": "1" });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("validation_failed");
    }
  });

  it("answers 403 to a member", async () => {
    const { m, orgId } = await team();
    const res = await call("PATCH", org(orgId), m.cookie, { name: "Mine" }, { "if-match": "1" });
    expect(res.statusCode).toBe(403);
    const zone = await call(
      "PATCH",
      org(orgId),
      m.cookie,
      { settings: { time_zone: "Asia/Jakarta" } },
      { "if-match": "1" },
    );
    expect(zone.statusCode).toBe(403);
  });
});

describe("PATCH /api/organizations/:orgId settings.time_zone (T-126, OQ-180, OQ-183)", () => {
  it("sets, changes and clears the report time zone with If-Match, keeping other settings keys", async () => {
    const { o, a, orgId } = await team();
    await owner`update organizations set settings = '{"other": 1}'::jsonb where id = ${orgId}`;

    const set = await call(
      "PATCH",
      org(orgId),
      o.cookie,
      { settings: { time_zone: "Asia/Kolkata" } },
      { "if-match": "1" },
    );
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({ settings: { other: 1, time_zone: "Asia/Kolkata" }, version: 2 });

    const same = await call(
      "PATCH",
      org(orgId),
      a.cookie,
      { settings: { time_zone: "Asia/Kolkata" } },
      { "if-match": "2" },
    );
    expect(same.json().version).toBe(2);

    const utc = await call(
      "PATCH",
      org(orgId),
      a.cookie,
      { settings: { time_zone: "UTC" } },
      { "if-match": "2" },
    );
    expect(utc.json()).toMatchObject({ settings: { other: 1, time_zone: "UTC" }, version: 3 });

    const cleared = await call(
      "PATCH",
      org(orgId),
      o.cookie,
      { settings: { time_zone: null } },
      { "if-match": "3" },
    );
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().settings).toEqual({ other: 1 });
    expect(cleared.json().version).toBe(4);

    const [row] = await owner`select settings from organizations where id = ${orgId}`;
    expect(row?.settings).toEqual({ other: 1 });
  });

  it("refuses an unknown time zone or settings key (400 validation_failed) and changes nothing", async () => {
    const { o, orgId } = await team();
    for (const settings of [
      { time_zone: "Mars/Olympus_Mons" },
      { time_zone: "" },
      { time_zone: 7 },
      { other: "x" },
      {},
    ]) {
      const res = await call("PATCH", org(orgId), o.cookie, { settings }, { "if-match": "1" });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("validation_failed");
    }
    const after = await call("GET", org(orgId), o.cookie);
    expect(after.json()).toMatchObject({ settings: {}, version: 1 });
  });
});

describe("GET /api/organizations/:orgId/members (R-04)", () => {
  it("lists members with user, role, status, joined_at, is_last_owner and total, to any active member", async () => {
    const { o, m, orgId, ownerId } = await team();
    const res = await call("GET", `${org(orgId)}/members`, m.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(3);
    expect(body.next_cursor).toBeNull();
    expect(body.items.map((i: { user: { name: string } }) => i.user.name)).toEqual([
      "Ada Admin",
      "Max Member",
      "Olive Owner",
    ]);
    const own = body.items.find((i: { id: string }) => i.id === ownerId);
    expect(own).toMatchObject({
      user: { id: o.userId, name: "Olive Owner", image: null },
      role: "owner",
      status: "active",
      is_last_owner: true,
    });
    expect(own.user.email).toMatch(/@example\.test$/);
    expect(Date.parse(own.joined_at)).not.toBeNaN();
    expect(body.items.filter((i: { is_last_owner: boolean }) => i.is_last_owner)).toHaveLength(1);
  });

  it("filters by q, role and status; sorts; pages with an opaque cursor", async () => {
    const { o, orgId, memberId } = await team();
    await owner`update organization_members set status = 'suspended' where id = ${memberId}`;
    const list = (query: string) => call("GET", `${org(orgId)}/members?${query}`, o.cookie);

    expect((await list("q=max")).json().items).toHaveLength(1);
    expect((await list("q=EXAMPLE.TEST")).json().total).toBe(3);
    expect((await list("q=%25")).json().total).toBe(0);
    expect((await list("role=owner&role=admin")).json().total).toBe(2);
    expect((await list("status=suspended")).json().items[0].id).toBe(memberId);
    const byRole = (await list("sort=role")).json().items.map((i: { role: string }) => i.role);
    expect(byRole).toEqual(["owner", "admin", "member"]);
    const byNameDesc = (await list("sort=-name"))
      .json()
      .items.map((i: { user: { name: string } }) => i.user.name);
    expect(byNameDesc).toEqual(["Olive Owner", "Max Member", "Ada Admin"]);

    const first = (await list("limit=2")).json();
    expect(first).toMatchObject({ total: 3, next_cursor: expect.any(String) });
    const second = (await list(`limit=2&cursor=${first.next_cursor}`)).json();
    expect(second.items).toHaveLength(1);
    expect(second.next_cursor).toBeNull();
    expect(new Set([...first.items, ...second.items].map((i: { id: string }) => i.id)).size).toBe(3);

    expect((await list("cursor=bm9wZQ")).statusCode).toBe(400);
    expect((await list("sort=email")).statusCode).toBe(400);
    expect((await list("role=boss")).statusCode).toBe(400);
  });

  it("shows only the organization's own members, and nothing outside it", async () => {
    const { a, orgId } = await team();
    // RLS also shows the caller's own memberships elsewhere (OQ-041): the admin's own organization must not leak in.
    const res = await call("GET", `${org(orgId)}/members`, a.cookie);
    expect(res.json().total).toBe(3);
    const mine = res.json().items.filter((i: { user: { id: string } }) => i.user.id === a.userId);
    expect(mine).toEqual([expect.objectContaining({ role: "admin" })]);
    const stranger = await signUp("Sam Stranger", "Elsewhere");
    expect((await call("GET", `${org(orgId)}/members`, stranger.cookie)).statusCode).toBe(404);
    const ownList = await call("GET", `${org(a.orgId)}/members`, a.cookie);
    expect(ownList.json().total).toBe(1);
  });
});

describe("PATCH /api/organizations/:orgId/members/:memberId (R-04, OQ-067)", () => {
  it("lets an admin change a member's role, suspend and reactivate; each change is audited", async () => {
    const { a, orgId, memberId, m } = await team();
    const promoted = await patchMember(a, orgId, memberId, { role: "admin" });
    expect(promoted.statusCode).toBe(200);
    expect(promoted.json()).toMatchObject({ id: memberId, role: "admin", status: "active" });

    expect((await patchMember(a, orgId, memberId, { status: "suspended" })).json().status).toBe("suspended");
    expect((await patchMember(a, orgId, memberId, { status: "active" })).json().status).toBe("active");

    const rows = await auditFor(memberId);
    expect(rows.map((r) => r.action)).toEqual([
      "member.role_changed",
      "member.suspended",
      "member.reactivated",
    ]);
    expect(rows[0]).toMatchObject({
      actor_type: "user",
      actor_id: a.userId,
      target_type: "organization_member",
      organization_id: orgId,
      before: { user_id: m.userId, role: "member" },
      after: { user_id: m.userId, role: "admin" },
    });
    expect(rows[1]).toMatchObject({ before: { status: "active" }, after: { status: "suspended" } });
  });

  it("writes nothing and audits nothing when nothing changes", async () => {
    const { a, orgId, memberId } = await team();
    const res = await patchMember(a, orgId, memberId, { role: "member", status: "active" });
    expect(res.statusCode).toBe(200);
    expect(await auditFor(memberId)).toHaveLength(0);
  });

  it("answers 403 to a member, and audits nothing", async () => {
    const { m, orgId, adminId } = await team();
    const res = await patchMember(m, orgId, adminId, { status: "suspended" });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("forbidden");
    expect(await auditFor(adminId)).toHaveLength(0);
  });

  it("lets only an owner change an owner or grant owner", async () => {
    const { o, a, orgId, ownerId, memberId } = await team();
    expect((await patchMember(a, orgId, ownerId, { role: "admin" })).statusCode).toBe(403);
    expect((await patchMember(a, orgId, ownerId, { status: "suspended" })).statusCode).toBe(403);
    expect((await patchMember(a, orgId, memberId, { role: "owner" })).statusCode).toBe(403);
    expect(await auditFor(ownerId)).toHaveLength(0);

    const granted = await patchMember(o, orgId, memberId, { role: "owner" });
    expect(granted.statusCode).toBe(200);
    expect(granted.json()).toMatchObject({ role: "owner", is_last_owner: false });
  });

  it("refuses to demote or suspend the last active owner (409 last_owner), even themselves", async () => {
    const { o, orgId, ownerId, memberId } = await team();
    for (const body of [{ role: "admin" }, { status: "suspended" }]) {
      const res = await patchMember(o, orgId, ownerId, body);
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe("last_owner");
    }
    // With a second active owner, the first may step down.
    await patchMember(o, orgId, memberId, { role: "owner" });
    const stepped = await patchMember(o, orgId, ownerId, { role: "admin" });
    expect(stepped.statusCode).toBe(200);
    expect(stepped.json().role).toBe("admin");
  });

  it("does not count a suspended owner as an active one", async () => {
    const { o, orgId, ownerId, memberId } = await team();
    await owner`update organization_members set role = 'owner', status = 'suspended' where id = ${memberId}`;
    expect((await patchMember(o, orgId, ownerId, { role: "member" })).json().error).toBe("last_owner");
  });

  it("lets one of two owners demoting each other at once succeed, never both", async () => {
    const { o, m, orgId, ownerId, memberId } = await team();
    await owner`update organization_members set role = 'owner' where id = ${memberId}`;
    const results = await Promise.all([
      patchMember(o, orgId, memberId, { role: "member" }),
      patchMember(m, orgId, ownerId, { role: "member" }),
    ]);
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes[0]).toBe(200);
    // The loser's role is read again under the organization lock: they are no longer an owner.
    expect(codes[1]).toBe(403);
    const [{ n }] = (await owner`select count(*)::int as n from organization_members
      where organization_id = ${orgId} and role = 'owner' and status = 'active'`) as unknown as [
      { n: number },
    ];
    expect(n).toBe(1);
  });

  it("answers 404 for a member of another organization, and validates the body", async () => {
    const { a, orgId } = await team();
    const other = await team();
    expect((await patchMember(a, orgId, other.memberId, { role: "admin" })).statusCode).toBe(404);
    expect((await patchMember(a, orgId, randomUUID(), { role: "admin" })).statusCode).toBe(404);
    const stranger = await signUp("Sam Stranger", "Elsewhere");
    expect((await patchMember(stranger, orgId, other.memberId, { role: "admin" })).statusCode).toBe(404);
    for (const body of [{}, { status: "invited" }, { role: "boss" }]) {
      expect((await patchMember(a, orgId, other.memberId, body)).statusCode).toBe(400);
    }
  });
});

describe("DELETE /api/organizations/:orgId/members/:memberId (R-04, OQ-068)", () => {
  async function project(orgId: string, pm: Account | null = null): Promise<string> {
    const [row] = await owner`insert into projects (organization_id, name, project_manager_id)
      values (${orgId}, 'Rover', ${pm?.userId ?? null}) returning id`;
    return row?.id as string;
  }

  it("removes the member and their project memberships, and audits it", async () => {
    const { a, m, orgId, memberId } = await team();
    const projectId = await project(orgId);
    await owner`insert into project_members (organization_id, project_id, user_id, role)
      values (${orgId}, ${projectId}, ${m.userId}, 'developer')`;

    const res = await call("DELETE", member(orgId, memberId), a.cookie);
    expect(res.statusCode).toBe(204);
    expect(await owner`select 1 from organization_members where id = ${memberId}`).toHaveLength(0);
    expect(await owner`select 1 from project_members where user_id = ${m.userId}`).toHaveLength(0);
    // Their own organization is untouched.
    expect(await owner`select 1 from organization_members where user_id = ${m.userId}`).toHaveLength(1);

    const [row] = await auditFor(memberId);
    expect(row).toMatchObject({
      action: "member.removed",
      actor_id: a.userId,
      before: { user_id: m.userId, role: "member", status: "active" },
      after: null,
    });
    expect((await call("GET", org(orgId), m.cookie)).statusCode).toBe(404);
  });

  it("refuses a member still referenced (409 member_in_use) and changes nothing", async () => {
    const { a, m, orgId, memberId } = await team();
    const projectId = await project(orgId);
    await owner`insert into project_members (organization_id, project_id, user_id, role)
      values (${orgId}, ${projectId}, ${m.userId}, 'developer')`;
    await owner`insert into tasks (organization_id, project_id, title, assignee_id)
      values (${orgId}, ${projectId}, 'Wire the motors', ${m.userId})`;

    const res = await call("DELETE", member(orgId, memberId), a.cookie);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("member_in_use");
    expect(await owner`select 1 from organization_members where id = ${memberId}`).toHaveLength(1);
    expect(await owner`select 1 from project_members where user_id = ${m.userId}`).toHaveLength(1);
    expect(await auditFor(memberId)).toHaveLength(0);

    const { a: a2, m: pm, orgId: org2, memberId: pmId } = await team();
    await project(org2, pm);
    expect((await call("DELETE", member(org2, pmId), a2.cookie)).json().error).toBe("member_in_use");
  });

  it("refuses the last active owner (409 last_owner), answers 403 to a member and to an admin on an owner", async () => {
    const { o, a, m, orgId, ownerId, adminId } = await team();
    expect((await call("DELETE", member(orgId, ownerId), o.cookie)).json().error).toBe("last_owner");
    expect((await call("DELETE", member(orgId, adminId), m.cookie)).statusCode).toBe(403);
    expect((await call("DELETE", member(orgId, ownerId), a.cookie)).statusCode).toBe(403);
    expect(await auditFor(ownerId)).toHaveLength(0);
  });

  it("answers 404 for an unknown member or one of another organization", async () => {
    const { a, orgId } = await team();
    const other = await team();
    expect((await call("DELETE", member(orgId, randomUUID()), a.cookie)).statusCode).toBe(404);
    expect((await call("DELETE", member(orgId, other.memberId), a.cookie)).statusCode).toBe(404);
    expect(await owner`select 1 from organization_members where id = ${other.memberId}`).toHaveLength(1);
  });
});
