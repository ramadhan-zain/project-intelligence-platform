// Design reference API (T-083, FR-6.3, AC-21; OQ-012, OQ-053, OQ-156 – OQ-160) against real PostgreSQL: publish,
// review and decide once with the approval record and audit row, a new URL withdrawing the review, implementation
// progress over the reference's task and its requirement's tasks, outstanding design dependencies, design feedback,
// permissions and tenant isolation.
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
      password: PASSWORD,
      organization_name: `Own ${randomUUID().slice(0, 8)}`,
    },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json();
  return {
    userId: body.user.id,
    orgId: body.memberships[0].organization.id,
    cookie: sessionCookie(res) as string,
  };
}

function call(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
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

const listUrl = (projectId: string, query = "") => `/api/projects/${projectId}/design-references${query}`;
const refUrl = (id: string, extra = "") => `/api/design-references/${id}${extra}`;

/** Owner; manager, developer, designer, viewer of a `members` project; a member outside it; a stranger. */
async function world() {
  const o = await signUp("Olive Owner");
  const orgId = o.orgId;
  const [m, mgr, dev, designer, viewer, stranger] = await Promise.all([
    signUp("Max Member"),
    signUp("Mia Manager"),
    signUp("Dev Developer"),
    signUp("Dee Designer"),
    signUp("Vic Viewer"),
    signUp("Sam Stranger"),
  ]);
  for (const who of [m, mgr, dev, designer, viewer]) {
    await owner`insert into organization_members (organization_id, user_id, role, status)
      values (${orgId}, ${who.userId}, 'member', 'active')`;
  }
  const res = await call("POST", "/api/projects", o.cookie, {
    organization_id: orgId,
    name: "Checkout",
    visibility: "members",
  });
  expect(res.statusCode).toBe(201);
  const project = res.json();
  for (const [who, role] of [
    [mgr, "manager"],
    [dev, "developer"],
    [designer, "designer"],
    [viewer, "viewer"],
  ] as const) {
    await owner`insert into project_members (organization_id, project_id, user_id, role)
      values (${orgId}, ${project.id}, ${who.userId}, ${role})`;
  }
  return { o, m, mgr, dev, designer, viewer, stranger, orgId, projectId: project.id as string };
}

async function create(by: Account, projectId: string, body: object = {}) {
  const res = await call("POST", listUrl(projectId), by.cookie, {
    title: "Checkout flow",
    url: "https://www.figma.com/file/abc/Checkout",
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

async function requirement(by: Account, projectId: string, title: string): Promise<string> {
  const res = await call("POST", `/api/projects/${projectId}/requirements`, by.cookie, { title });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id;
}

async function task(by: Account, projectId: string, title: string, status = "backlog"): Promise<string> {
  const res = await call("POST", `/api/projects/${projectId}/tasks`, by.cookie, { title, status });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id;
}

const review = (by: Account, id: string) => call("POST", refUrl(id, "/review"), by.cookie);
const decide = (by: Account, id: string, decision: string, comment?: string) =>
  call("POST", refUrl(id, "/decision"), by.cookie, { decision, comment });

describe("publish, review and approve (AC-21, OQ-157)", () => {
  it("publishes not requested, asks for review once, and decides the pending review once with an audit row", async () => {
    const w = await world();
    const reqId = await requirement(w.o, w.projectId, "Pay by card");
    const ref = await create(w.designer, w.projectId, { requirement_id: reqId });
    expect(ref).toMatchObject({
      title: "Checkout flow",
      approval_status: "not_requested",
      version: 1,
      requirement: { id: reqId, code: "REQ-1", title: "Pay by card" },
      task: null,
      created_by: { id: w.designer.userId, name: "Dee Designer" },
      can_edit: true,
      can_decide: false,
      can_comment: true,
      approvals: [],
    });

    // Deciding before a review is asked for.
    const early = await decide(w.mgr, ref.id, "approved");
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toBe("not_in_review");

    const asked = await review(w.designer, ref.id);
    expect(asked.statusCode, asked.body).toBe(200);
    expect(asked.json()).toMatchObject({ approval_status: "pending", version: 2, can_decide: true });
    expect(asked.json().approvals).toMatchObject([
      { status: "pending", requested_by: { id: w.designer.userId }, approver: null },
    ]);
    // Asking again while pending changes nothing.
    const again = await review(w.designer, ref.id);
    expect(again.json()).toMatchObject({ version: 2 });
    expect(again.json().approvals).toHaveLength(1);

    const approved = await decide(w.mgr, ref.id, "approved", "Looks right");
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.json()).toMatchObject({ approval_status: "approved", can_decide: false, version: 3 });
    expect(approved.json().approvals).toMatchObject([
      { status: "approved", approver: { id: w.mgr.userId, name: "Mia Manager" }, comment: "Looks right" },
    ]);
    expect(approved.json().approvals[0].decided_at).not.toBeNull();

    const twice = await decide(w.mgr, ref.id, "rejected");
    expect(twice.statusCode).toBe(409);
    expect(twice.json().error).toBe("already_decided");
    const reask = await review(w.designer, ref.id);
    expect(reask.statusCode).toBe(409);
    expect(reask.json().error).toBe("already_decided");

    const rows = await owner`select entity_type, approval_type, status, approver_id from approvals
      where entity_id = ${ref.id}`;
    expect(rows).toEqual([
      {
        entity_type: "design_reference",
        approval_type: "internal",
        status: "approved",
        approver_id: w.mgr.userId,
      },
    ]);
    const audit = await owner`select action, actor_id, project_id, before, after from audit_log
      where target_id = ${ref.id}`;
    expect(audit).toEqual([
      {
        action: "design_reference.approved",
        actor_id: w.mgr.userId,
        project_id: w.projectId,
        before: { version: 2, approval_status: "pending" },
        after: { version: 3, approval_status: "approved", comment: "Looks right" },
      },
    ]);
  });

  it("lets a rejected design be asked for again, and a designer decide it (OQ-053)", async () => {
    const w = await world();
    const ref = await create(w.designer, w.projectId);
    await review(w.designer, ref.id);
    const rejected = await decide(w.designer, ref.id, "rejected", "Spacing is off");
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect(rejected.json().approval_status).toBe("rejected");
    const asked = await review(w.designer, ref.id);
    expect(asked.json().approval_status).toBe("pending");
    expect(asked.json().approvals.map((a: { status: string }) => a.status)).toEqual(["pending", "rejected"]);
    const audit = await owner`select action from audit_log where target_id = ${ref.id}`;
    expect(audit.map((r) => r.action)).toEqual(["design_reference.rejected"]);
  });

  it("withdraws a pending review when the URL changes, keeps it for a new title, and checks If-Match", async () => {
    const w = await world();
    const ref = await create(w.designer, w.projectId);
    const asked = (await review(w.designer, ref.id)).json();

    const retitled = await call(
      "PATCH",
      refUrl(ref.id),
      w.designer.cookie,
      { title: "Checkout v2" },
      { "if-match": String(asked.version) },
    );
    expect(retitled.statusCode, retitled.body).toBe(200);
    expect(retitled.json()).toMatchObject({ title: "Checkout v2", approval_status: "pending", version: 3 });

    const stale = await call(
      "PATCH",
      refUrl(ref.id),
      w.designer.cookie,
      { url: "https://www.figma.com/file/xyz" },
      { "if-match": "1" },
    );
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "version_conflict", current: { version: 3 } });

    const moved = await call(
      "PATCH",
      refUrl(ref.id),
      w.designer.cookie,
      { url: "https://www.figma.com/file/xyz" },
      { "if-match": "3" },
    );
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json()).toMatchObject({ approval_status: "not_requested", can_decide: false, version: 4 });
    expect(moved.json().approvals).toMatchObject([{ status: "withdrawn" }]);
  });

  it("refuses links outside the project and URLs that are not http(s)", async () => {
    const w = await world();
    const other = await call("POST", "/api/projects", w.o.cookie, {
      organization_id: w.orgId,
      name: "Other",
    });
    const otherTask = await task(w.o, other.json().id, "Elsewhere");
    const bad = await call("POST", listUrl(w.projectId), w.designer.cookie, {
      title: "X",
      url: "https://example.test/x",
      task_id: otherTask,
    });
    expect(bad.statusCode).toBe(404);
    expect(bad.json().issues).toEqual([{ field: "body.task_id", message: "Not in this project" }]);
    const notHttp = await call("POST", listUrl(w.projectId), w.designer.cookie, {
      title: "X",
      url: "javascript:alert(1)",
    });
    expect(notHttp.statusCode).toBe(400);
  });
});

describe("implementation progress and outstanding design dependencies (FR-6.3, OQ-159, OQ-160)", () => {
  it("counts the reference's task and its requirement's tasks, cancelled left out, and flags started work", async () => {
    const w = await world();
    const reqId = await requirement(w.o, w.projectId, "Pay by card");
    const linked = [
      await task(w.o, w.projectId, "Card form", "done"),
      await task(w.o, w.projectId, "Card API", "in_progress"),
      await task(w.o, w.projectId, "Old idea", "cancelled"),
    ];
    for (const id of linked) {
      expect((await call("PUT", `/api/requirements/${reqId}/tasks/${id}`, w.o.cookie)).statusCode).toBe(200);
    }
    const own = await task(w.o, w.projectId, "Receipt screen", "todo");
    const ref = await create(w.designer, w.projectId, { requirement_id: reqId, task_id: own });
    expect(ref).toMatchObject({
      task: { id: own, title: "Receipt screen", status: "todo" },
      progress: { total: 3, done: 1, started: 2 },
      outstanding: true,
    });
    const quiet = await create(w.designer, w.projectId, { title: "Idle", task_id: own });
    expect(quiet).toMatchObject({ progress: { total: 1, done: 0, started: 0 }, outstanding: false });

    const outstanding = await call("GET", listUrl(w.projectId, "?outstanding=true"), w.viewer.cookie);
    expect(outstanding.statusCode).toBe(200);
    expect(outstanding.json().items.map((r: { id: string }) => r.id)).toEqual([ref.id]);

    await review(w.designer, ref.id);
    await decide(w.mgr, ref.id, "approved");
    const after = await call("GET", listUrl(w.projectId, "?outstanding=true"), w.viewer.cookie);
    expect(after.json()).toMatchObject({ items: [], total: 0 });

    const byRequirement = await call(
      "GET",
      listUrl(w.projectId, `?requirement_id=${reqId}`),
      w.viewer.cookie,
    );
    expect(byRequirement.json().items.map((r: { id: string }) => r.id)).toEqual([ref.id]);
    const byStatus = await call(
      "GET",
      listUrl(w.projectId, "?approval_status=not_requested"),
      w.viewer.cookie,
    );
    expect(byStatus.json().items.map((r: { id: string }) => r.id)).toEqual([quiet.id]);
  });
});

describe("design feedback (OQ-158)", () => {
  it("lists comments oldest first with their author and counts them on the reference", async () => {
    const w = await world();
    const ref = await create(w.designer, w.projectId);
    const first = await call("POST", refUrl(ref.id, "/comments"), w.mgr.cookie, { body: "Bigger button" });
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json()).toMatchObject({
      author: { id: w.mgr.userId, name: "Mia Manager" },
      body: "Bigger button",
    });
    await call("POST", refUrl(ref.id, "/comments"), w.dev.cookie, { body: "Fine by me" });
    const list = await call("GET", refUrl(ref.id, "/comments"), w.viewer.cookie);
    expect(list.json()).toMatchObject({ total: 2 });
    expect(list.json().items.map((c: { body: string }) => c.body)).toEqual(["Bigger button", "Fine by me"]);
    expect((await call("GET", refUrl(ref.id), w.viewer.cookie)).json().comments).toBe(2);
    const viewer = await call("POST", refUrl(ref.id, "/comments"), w.viewer.cookie, { body: "Me too" });
    expect(viewer.statusCode).toBe(403);
  });
});

describe("permissions and isolation (OQ-156)", () => {
  it("lets owners, managers and designers publish; others read only; decisions need approval.decide", async () => {
    const w = await world();
    for (const who of [w.o, w.mgr]) await create(who, w.projectId);
    for (const who of [w.dev, w.viewer]) {
      const res = await call("POST", listUrl(w.projectId), who.cookie, { title: "X", url: "https://x.test" });
      expect(res.statusCode).toBe(403);
    }
    const ref = await create(w.designer, w.projectId);
    const asViewer = await call("GET", refUrl(ref.id), w.viewer.cookie);
    expect(asViewer.statusCode).toBe(200);
    expect(asViewer.json()).toMatchObject({ can_edit: false, can_decide: false, can_comment: false });
    const edit = await call("PATCH", refUrl(ref.id), w.dev.cookie, { title: "Mine" }, { "if-match": "1" });
    expect(edit.statusCode).toBe(403);
    expect((await review(w.dev, ref.id)).statusCode).toBe(403);
    await review(w.designer, ref.id);
    expect((await decide(w.dev, ref.id, "approved")).statusCode).toBe(403);
    expect((await call("GET", refUrl(ref.id), w.dev.cookie)).json().can_decide).toBe(false);
  });

  it("answers 404 to a member outside the project and to a stranger, whether or not it exists", async () => {
    const w = await world();
    const ref = await create(w.designer, w.projectId);
    for (const who of [w.m, w.stranger]) {
      expect((await call("GET", refUrl(ref.id), who.cookie)).statusCode).toBe(404);
      expect((await call("GET", listUrl(w.projectId), who.cookie)).statusCode).toBe(404);
      expect((await call("POST", refUrl(ref.id, "/comments"), who.cookie, { body: "Hi" })).statusCode).toBe(
        404,
      );
    }
    expect((await call("GET", refUrl(randomUUID()), w.o.cookie)).statusCode).toBe(404);
  });
});
