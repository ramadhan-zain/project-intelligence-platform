// Projects and project members (T-032, FR-1.3, FR-1.4, FR-1.5, R-05–R-07, OQ-030, OQ-070–OQ-074) against real
// PostgreSQL: field validation, the permission matrix on every route, and the audit trail of member changes.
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
async function signUp(name: string, organizationName = `Own ${randomUUID().slice(0, 8)}`): Promise<Account> {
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

async function join(account: Account, orgId: string, role: string, status = "active"): Promise<void> {
  await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${orgId}, ${account.userId}, ${role}, ${status})`;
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

const projectUrl = (id: string) => `/api/projects/${id}`;
const membersUrl = (id: string) => `/api/projects/${id}/members`;
const memberUrl = (id: string, memberId: string) => `/api/projects/${id}/members/${memberId}`;
const listUrl = (orgId: string, extra = "") => `/api/projects?organization_id=${orgId}${extra}`;

async function createProject(by: Account, orgId: string, body: object = {}): Promise<Res> {
  return call("POST", "/api/projects", by.cookie, { organization_id: orgId, name: "Apollo", ...body });
}

/** Adds a project membership directly (as the owner role); returns its id. */
async function addToProject(account: Account, orgId: string, projectId: string, role: string) {
  const [row] = await owner`insert into project_members (organization_id, project_id, user_id, role)
    values (${orgId}, ${projectId}, ${account.userId}, ${role}) returning id`;
  return row?.id as string;
}

async function auditFor(targetId: string) {
  return owner`select actor_type, actor_id, action, target_type, project_id, before, after, organization_id
    from audit_log where target_id = ${targetId} order by created_at, id`;
}

/**
 * An organization with an owner, an admin and a plain member; a `members` project with a manager, a developer
 * and a viewer; an `organization` project nobody is a member of; and someone from another organization.
 */
async function world() {
  const o = await signUp("Olive Owner", `Team ${randomUUID().slice(0, 8)}`);
  const orgId = o.orgId;
  const [a, m, mgr, dev, viewer, stranger] = await Promise.all([
    signUp("Ada Admin"),
    signUp("Max Member"),
    signUp("Mia Manager"),
    signUp("Dev Developer"),
    signUp("Vic Viewer"),
    signUp("Sam Stranger"),
  ]);
  await join(a, orgId, "admin");
  for (const who of [m, mgr, dev, viewer]) await join(who, orgId, "member");

  const closed = (await createProject(o, orgId, { name: "Closed", visibility: "members" })).json();
  const open = (await createProject(o, orgId, { name: "Open", visibility: "organization" })).json();
  const ids = {
    manager: await addToProject(mgr, orgId, closed.id, "manager"),
    developer: await addToProject(dev, orgId, closed.id, "developer"),
    viewer: await addToProject(viewer, orgId, closed.id, "viewer"),
  };
  return { o, a, m, mgr, dev, viewer, stranger, orgId, closed, open, ids };
}

describe("POST /api/projects (FR-1.3, OQ-071)", () => {
  it("creates a project with every FR-1.3 field and audits it", async () => {
    const o = await signUp("Olive Owner");
    const res = await createProject(o, o.orgId, {
      name: "Apollo",
      description: "Moonshot",
      status: "active",
      visibility: "members",
      project_manager_id: o.userId,
      start_date: "2026-01-05",
      target_date: "2026-06-30",
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({
      organization_id: o.orgId,
      name: "Apollo",
      description: "Moonshot",
      status: "active",
      visibility: "members",
      project_manager: { id: o.userId, name: "Olive Owner" },
      start_date: "2026-01-05",
      target_date: "2026-06-30",
      my_role: null,
      repository_count: 0,
      task_counts: { open: 0, blocked: 0 },
      progress: null,
      version: 1,
    });
    expect(body.permissions).toContain("project.manage");
    const audit = await auditFor(body.id);
    expect(audit).toEqual([
      expect.objectContaining({
        actor_type: "user",
        actor_id: o.userId,
        action: "project.created",
        target_type: "project",
        project_id: body.id,
        organization_id: o.orgId,
        after: expect.objectContaining({ name: "Apollo", visibility: "members" }),
      }),
    ]);
  });

  it("defaults to planned, organization-visible, without a manager", async () => {
    const o = await signUp("Olive Owner");
    const res = await createProject(o, o.orgId);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      status: "planned",
      visibility: "organization",
      description: null,
      project_manager: null,
      start_date: null,
      target_date: null,
    });
  });

  it("lets owners and admins create, refuses members, hides the organization from others", async () => {
    const { o, a, m, stranger, orgId } = await world();
    expect((await createProject(o, orgId)).statusCode).toBe(201);
    expect((await createProject(a, orgId)).statusCode).toBe(201);
    const refused = await createProject(m, orgId);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBe("forbidden");
    expect((await createProject(stranger, orgId)).statusCode).toBe(404);
    expect(
      (await call("POST", "/api/projects", undefined, { organization_id: orgId, name: "X" })).statusCode,
    ).toBe(401);
  });

  it("validates fields: name, dates in order, a project manager who is an active member", async () => {
    const { o, stranger, m, orgId } = await world();
    const blank = await createProject(o, orgId, { name: " " });
    expect(blank.statusCode).toBe(400);
    expect(blank.json().issues[0].field).toBe("body.name");

    const dates = await createProject(o, orgId, { start_date: "2026-05-01", target_date: "2026-04-01" });
    expect(dates.statusCode).toBe(400);
    expect(dates.json().issues[0].field).toBe("body.target_date");

    const outsider = await createProject(o, orgId, { project_manager_id: stranger.userId });
    expect(outsider.statusCode).toBe(400);
    expect(outsider.json().issues).toEqual([
      { field: "body.project_manager_id", message: "Not an active member of the organization" },
    ]);

    await owner`update organization_members set status = 'suspended'
      where organization_id = ${orgId} and user_id = ${m.userId}`;
    const suspended = await createProject(o, orgId, { project_manager_id: m.userId });
    expect(suspended.statusCode).toBe(400);
  });
});

describe("permission matrix on every route (FR-1.5, OQ-051)", () => {
  // Expected status per caller: read the `members` project, change it, add a member to it, list its members.
  const CASES: [string, number, number, number, number][] = [
    ["o", 200, 200, 201, 200],
    ["a", 200, 200, 201, 200],
    ["mgr", 200, 200, 201, 200],
    ["dev", 200, 403, 403, 200],
    ["viewer", 200, 403, 403, 200],
    ["m", 404, 404, 404, 404],
    ["stranger", 404, 404, 404, 404],
  ];

  it.each(CASES)(
    "%s → read %i, change %i, add member %i, list members %i",
    async (who, get, patch, add, list) => {
      const w = await world();
      const caller = w[who as keyof typeof w] as Account;
      const newcomer = await signUp("Nia Newcomer");
      await join(newcomer, w.orgId, "member");

      const read = await call("GET", projectUrl(w.closed.id), caller.cookie);
      expect(read.statusCode).toBe(get);
      const changed = await call(
        "PATCH",
        projectUrl(w.closed.id),
        caller.cookie,
        { status: "active" },
        {
          "if-match": String(w.closed.version),
        },
      );
      expect(changed.statusCode).toBe(patch);
      const added = await call("POST", membersUrl(w.closed.id), caller.cookie, {
        user_id: newcomer.userId,
        role: "qa",
      });
      expect(added.statusCode).toBe(add);
      expect((await call("GET", membersUrl(w.closed.id), caller.cookie)).statusCode).toBe(list);
    },
  );

  it("lets a member without a project role read an organization-visible project as a viewer", async () => {
    const { m, open } = await world();
    const res = await call("GET", projectUrl(open.id), m.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().my_role).toBeNull();
    expect(res.json().permissions).toEqual([
      "project.read",
      "task.read",
      "activity.read",
      "requirement.read",
    ]);
    expect(
      (await call("PATCH", projectUrl(open.id), m.cookie, { name: "Mine" }, { "if-match": "1" })).statusCode,
    ).toBe(403);
  });

  it("reports each caller's permissions on the project (R-06)", async () => {
    const { mgr, dev, viewer, closed } = await world();
    const perms = async (who: Account) => (await call("GET", projectUrl(closed.id), who.cookie)).json();
    expect(await perms(mgr)).toMatchObject({ my_role: "manager" });
    expect((await perms(mgr)).permissions).toContain("project.manage");
    expect((await perms(dev)).permissions).toEqual([
      "project.read",
      "task.read",
      "activity.read",
      "task.write",
      "document.write",
      "comment.write",
      "requirement.read",
    ]);
    expect((await perms(viewer)).permissions).toEqual([
      "project.read",
      "task.read",
      "activity.read",
      "requirement.read",
    ]);
  });

  it("answers 404 for an unknown project and once the caller's membership is suspended", async () => {
    const { mgr, orgId, closed } = await world();
    expect((await call("GET", projectUrl(randomUUID()), mgr.cookie)).statusCode).toBe(404);
    await owner`update organization_members set status = 'suspended'
      where organization_id = ${orgId} and user_id = ${mgr.userId}`;
    expect((await call("GET", projectUrl(closed.id), mgr.cookie)).statusCode).toBe(404);
  });
});

describe("GET /api/projects (R-05)", () => {
  it("lists only what the caller may read, with the total", async () => {
    const { o, m, dev, stranger, orgId, closed, open } = await world();
    const names = async (who: Account) => {
      const res = await call("GET", listUrl(orgId, "&sort=name"), who.cookie);
      expect(res.statusCode).toBe(200);
      return res.json();
    };
    expect(await names(o)).toMatchObject({ items: [{ id: closed.id }, { id: open.id }], total: 2 });
    expect(await names(dev)).toMatchObject({ items: [{ id: closed.id }, { id: open.id }], total: 2 });
    expect(await names(m)).toMatchObject({ items: [{ id: open.id, my_role: null }], total: 1 });
    expect((await call("GET", listUrl(orgId), stranger.cookie)).statusCode).toBe(404);
  });

  it("hides archived projects unless asked, filters by status, name and membership, and pages", async () => {
    const { o, dev, orgId, closed, open } = await world();
    const archived = (await createProject(o, orgId, { name: "Old", status: "archived" })).json();
    const ids = async (who: Account, extra: string) =>
      (await call("GET", listUrl(orgId, extra), who.cookie)).json().items.map((p: { id: string }) => p.id);

    expect(await ids(o, "&sort=name")).toEqual([closed.id, open.id]);
    expect(await ids(o, "&status=archived")).toEqual([archived.id]);
    expect(await ids(o, "&status=archived&status=planned&sort=name")).toEqual([
      closed.id,
      archived.id,
      open.id,
    ]);
    expect(await ids(o, "&q=clo")).toEqual([closed.id]);
    expect(await ids(dev, "&mine=true")).toEqual([closed.id]);

    const first = (await call("GET", listUrl(orgId, "&sort=name&limit=1"), o.cookie)).json();
    expect(first).toMatchObject({ items: [{ id: closed.id }], total: 2 });
    const second = (
      await call("GET", listUrl(orgId, `&sort=name&limit=1&cursor=${first.next_cursor}`), o.cookie)
    ).json();
    expect(second).toMatchObject({ items: [{ id: open.id }], next_cursor: null });
  });

  it("sorts by last activity, newest first, by default", async () => {
    const { o, orgId, closed, open } = await world();
    await owner`update projects set updated_at = now() + interval '1 hour' where id = ${closed.id}`;
    const res = (await call("GET", listUrl(orgId), o.cookie)).json();
    expect(res.items.map((p: { id: string }) => p.id)).toEqual([closed.id, open.id]);
    expect(new Date(res.items[0].last_activity_at).getTime()).toBeGreaterThan(
      new Date(res.items[1].last_activity_at).getTime(),
    );
  });
});

describe("PATCH /api/projects/:projectId", () => {
  it("changes fields with If-Match, bumps the version and audits the change", async () => {
    const { mgr, closed } = await world();
    const res = await call(
      "PATCH",
      projectUrl(closed.id),
      mgr.cookie,
      { name: "Closed Beta", target_date: "2026-09-01", project_manager_id: mgr.userId },
      { "if-match": '"1"' },
    );
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      name: "Closed Beta",
      target_date: "2026-09-01",
      project_manager: { id: mgr.userId, name: "Mia Manager" },
      version: 2,
    });
    const audit = await auditFor(closed.id);
    expect(audit.at(-1)).toMatchObject({
      action: "project.updated",
      actor_id: mgr.userId,
      project_id: closed.id,
      before: { name: "Closed", target_date: null, project_manager_id: null },
      after: { name: "Closed Beta", target_date: "2026-09-01", project_manager_id: mgr.userId },
    });
  });

  it("writes nothing for a patch that changes nothing", async () => {
    const { o, closed } = await world();
    const res = await call("PATCH", projectUrl(closed.id), o.cookie, { name: "Closed" }, { "if-match": "1" });
    expect(res.statusCode).toBe(200);
    expect(res.json().version).toBe(1);
    expect((await auditFor(closed.id)).map((e) => e.action)).toEqual(["project.created"]);
  });

  it("needs If-Match and answers a stale one with the current project", async () => {
    const { o, closed } = await world();
    const missing = await call("PATCH", projectUrl(closed.id), o.cookie, { name: "X" });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().issues[0].field).toBe("headers.if-match");

    await call("PATCH", projectUrl(closed.id), o.cookie, { name: "First" }, { "if-match": "1" });
    const stale = await call(
      "PATCH",
      projectUrl(closed.id),
      o.cookie,
      { name: "Second" },
      { "if-match": "1" },
    );
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "version_conflict", current: { name: "First", version: 2 } });
  });

  it("checks dates against the stored ones and the project manager's membership", async () => {
    const { o, stranger, closed } = await world();
    await call("PATCH", projectUrl(closed.id), o.cookie, { start_date: "2026-05-01" }, { "if-match": "1" });
    const early = await call(
      "PATCH",
      projectUrl(closed.id),
      o.cookie,
      { target_date: "2026-04-01" },
      {
        "if-match": "2",
      },
    );
    expect(early.statusCode).toBe(400);
    expect(early.json().issues[0].field).toBe("body.target_date");
    const outsider = await call(
      "PATCH",
      projectUrl(closed.id),
      o.cookie,
      { project_manager_id: stranger.userId },
      {
        "if-match": "2",
      },
    );
    expect(outsider.statusCode).toBe(400);
    expect(outsider.json().issues[0].field).toBe("body.project_manager_id");
  });

  // T-129 (FR-6.2, OQ-098, OQ-191): the project's risk thresholds; the risks route judges by them.
  it("changes risk thresholds with If-Match, keeps the others, audits, and null returns the defaults", async () => {
    const { mgr, viewer, closed } = await world();
    const patch = (body: object, version: number) =>
      call("PATCH", projectUrl(closed.id), mgr.cookie, body, { "if-match": String(version) });

    const set = await patch(
      { settings: { risk_thresholds: { blocked_days: 7, approval_pending_days: 10 } } },
      1,
    );
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({
      version: 2,
      settings: { risk_thresholds: { blocked_days: 7, approval_pending_days: 10 } },
    });
    expect((await auditFor(closed.id)).at(-1)).toMatchObject({
      action: "project.updated",
      actor_id: mgr.userId,
      before: { settings: {} },
      after: { settings: { risk_thresholds: { blocked_days: 7, approval_pending_days: 10 } } },
    });
    const risks = await call("GET", `${projectUrl(closed.id)}/risks`, viewer.cookie);
    expect(risks.json().thresholds).toEqual({ blocked_days: 7, approval_pending_days: 10 });

    // One threshold back to its default; the other and the progress rule stay.
    await patch({ settings: { progress_rule: { rule: "priority_weighted" } } }, 2);
    const one = await patch({ settings: { risk_thresholds: { blocked_days: null } } }, 3);
    expect(one.json().settings).toEqual({
      progress_rule: { rule: "priority_weighted" },
      risk_thresholds: { approval_pending_days: 10 },
    });
    expect((await call("GET", `${projectUrl(closed.id)}/risks`, viewer.cookie)).json().thresholds).toEqual({
      blocked_days: 3,
      approval_pending_days: 10,
    });

    // `null` for all: nothing stored, the defaults apply.
    const all = await patch({ settings: { risk_thresholds: null } }, 4);
    expect(all.json().settings).toEqual({ progress_rule: { rule: "priority_weighted" } });
    const [row] = await owner`select settings from projects where id = ${closed.id}`;
    expect(row?.settings).toEqual({ progress_rule: { rule: "priority_weighted" } });
    const stale = await patch({ settings: { risk_thresholds: { blocked_days: 4 } } }, 4);
    expect(stale.statusCode).toBe(409);
  });

  it("validates risk thresholds: whole days 1–365, known names only, managers only", async () => {
    const { dev, mgr, closed } = await world();
    for (const risk_thresholds of [
      { blocked_days: 0 },
      { blocked_days: 366 },
      { approval_pending_days: 2.5 },
      { approval_pending_days: "5" },
      { overdue_days: 2 },
    ]) {
      const res = await call(
        "PATCH",
        projectUrl(closed.id),
        mgr.cookie,
        { settings: { risk_thresholds } },
        { "if-match": "1" },
      );
      expect(res.statusCode, JSON.stringify(risk_thresholds)).toBe(400);
      expect(res.json().issues[0].field).toMatch(/^body\.settings\.risk_thresholds/);
    }
    const edges = await call(
      "PATCH",
      projectUrl(closed.id),
      mgr.cookie,
      { settings: { risk_thresholds: { blocked_days: 1, approval_pending_days: 365 } } },
      { "if-match": "1" },
    );
    expect(edges.statusCode).toBe(200);
    const refused = await call(
      "PATCH",
      projectUrl(closed.id),
      dev.cookie,
      { settings: { risk_thresholds: { blocked_days: 9 } } },
      { "if-match": "2" },
    );
    expect(refused.statusCode).toBe(403);
  });

  it("shows only valid stored thresholds and drops refused ones on the next change", async () => {
    const { o, closed } = await world();
    await owner`update projects set settings = ${owner.json({ risk_thresholds: { blocked_days: 0, approval_pending_days: 8, x: 1 } })}
      where id = ${closed.id}`;
    const read = await call("GET", projectUrl(closed.id), o.cookie);
    expect(read.json().settings).toEqual({ risk_thresholds: { approval_pending_days: 8 } });
    const changed = await call(
      "PATCH",
      projectUrl(closed.id),
      o.cookie,
      { settings: { risk_thresholds: { blocked_days: 6 } } },
      { "if-match": "1" },
    );
    expect(changed.json().settings).toEqual({
      risk_thresholds: { blocked_days: 6, approval_pending_days: 8 },
    });
  });

  it("hides a project from someone who loses read access by a visibility change", async () => {
    const { o, m, open } = await world();
    expect((await call("GET", projectUrl(open.id), m.cookie)).statusCode).toBe(200);
    await call("PATCH", projectUrl(open.id), o.cookie, { visibility: "members" }, { "if-match": "1" });
    expect((await call("GET", projectUrl(open.id), m.cookie)).statusCode).toBe(404);
  });
});

describe("project members (FR-1.4, R-07, OQ-072)", () => {
  it("adds an organization member with a role and audits it", async () => {
    const { mgr, m, closed } = await world();
    const res = await call("POST", membersUrl(closed.id), mgr.cookie, { user_id: m.userId, role: "qa" });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({
      user: { id: m.userId, name: "Max Member" },
      role: "qa",
      permissions: [],
    });
    expect(await auditFor(body.id)).toEqual([
      expect.objectContaining({
        action: "project_member.added",
        actor_id: mgr.userId,
        target_type: "project_member",
        project_id: closed.id,
        before: null,
        after: { user_id: m.userId, role: "qa" },
      }),
    ]);
    // The new role takes effect on the next request (NFR-17).
    expect((await call("GET", projectUrl(closed.id), m.cookie)).json().my_role).toBe("qa");
  });

  it("refuses a second membership, a non-member, a suspended member and the client role", async () => {
    const { o, dev, m, stranger, orgId, closed } = await world();
    const again = await call("POST", membersUrl(closed.id), o.cookie, { user_id: dev.userId, role: "qa" });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("already_member");

    const outsider = await call("POST", membersUrl(closed.id), o.cookie, {
      user_id: stranger.userId,
      role: "qa",
    });
    expect(outsider.statusCode).toBe(400);
    expect(outsider.json().issues[0].field).toBe("body.user_id");

    await owner`update organization_members set status = 'suspended'
      where organization_id = ${orgId} and user_id = ${m.userId}`;
    expect(
      (await call("POST", membersUrl(closed.id), o.cookie, { user_id: m.userId, role: "qa" })).statusCode,
    ).toBe(400);

    const client = await call("POST", membersUrl(closed.id), o.cookie, {
      user_id: dev.userId,
      role: "client",
    });
    expect(client.statusCode).toBe(400);
    expect(client.json().issues[0].field).toBe("body.role");
  });

  it("changes a member's role and audits it; an unchanged role writes nothing", async () => {
    const { mgr, dev, closed, ids } = await world();
    const res = await call("PATCH", memberUrl(closed.id, ids.developer), mgr.cookie, { role: "designer" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: ids.developer, role: "designer" });
    await call("PATCH", memberUrl(closed.id, ids.developer), mgr.cookie, { role: "designer" });
    expect(await auditFor(ids.developer)).toEqual([
      expect.objectContaining({
        action: "project_member.role_changed",
        actor_id: mgr.userId,
        project_id: closed.id,
        before: { user_id: dev.userId, role: "developer" },
        after: { user_id: dev.userId, role: "designer" },
      }),
    ]);
  });

  it("removes a member and audits it; the former member loses access", async () => {
    const { mgr, dev, closed, ids } = await world();
    const res = await call("DELETE", memberUrl(closed.id, ids.developer), mgr.cookie);
    expect(res.statusCode).toBe(204);
    expect(await auditFor(ids.developer)).toEqual([
      expect.objectContaining({
        action: "project_member.removed",
        before: { user_id: dev.userId, role: "developer" },
        after: null,
      }),
    ]);
    expect((await call("GET", projectUrl(closed.id), dev.cookie)).statusCode).toBe(404);
    expect((await call("DELETE", memberUrl(closed.id, ids.developer), mgr.cookie)).statusCode).toBe(404);
  });

  it("refuses developers and viewers, and members of another project", async () => {
    const { o, dev, viewer, orgId, closed, open, ids } = await world();
    expect(
      (await call("PATCH", memberUrl(closed.id, ids.viewer), dev.cookie, { role: "manager" })).statusCode,
    ).toBe(403);
    expect((await call("DELETE", memberUrl(closed.id, ids.developer), viewer.cookie)).statusCode).toBe(403);
    // A membership id of one project is not found through another.
    expect((await call("DELETE", memberUrl(open.id, ids.developer), o.cookie)).statusCode).toBe(404);
    const [row] =
      await owner`select count(*)::int as n from project_members where organization_id = ${orgId}`;
    expect(row?.n).toBe(3);
  });

  it("lists members by name, filtered by role and search", async () => {
    const { viewer, closed } = await world();
    const list = async (extra = "") =>
      (await call("GET", `${membersUrl(closed.id)}${extra}`, viewer.cookie))
        .json()
        .items.map((i: { user: { name: string } }) => i.user.name);
    expect(await list()).toEqual(["Dev Developer", "Mia Manager", "Vic Viewer"]);
    expect(await list("?role=manager&role=viewer")).toEqual(["Mia Manager", "Vic Viewer"]);
    expect(await list("?q=vic")).toEqual(["Vic Viewer"]);
  });
});
