// Requirement API (T-080, FR-2.3, FR-5.6, FR-5.7, FR-5.11, AC-11, AC-12; OQ-152 – OQ-155) against real PostgreSQL:
// codes, an edit as the next draft version until one is approved (then only a change request, T-081), decisions
// once on the latest version only, the approval record and audit row, history and diff, task links seen from both
// sides, statuses, permissions and tenant isolation.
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

const listUrl = (projectId: string, query = "") => `/api/projects/${projectId}/requirements${query}`;
const reqUrl = (id: string, extra = "") => `/api/requirements/${id}${extra}`;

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
  const res = await call("POST", listUrl(projectId), by.cookie, { title: "Pay by card", ...body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

const patch = (by: Account, id: string, version: number, body: object) =>
  call("PATCH", reqUrl(id), by.cookie, body, { "if-match": String(version) });

const decide = (by: Account, id: string, version: number, decision: string, comment?: string) =>
  call("POST", reqUrl(id, `/versions/${version}/decision`), by.cookie, { decision, comment });

async function task(by: Account, projectId: string, title: string): Promise<string> {
  const res = await call("POST", `/api/projects/${projectId}/tasks`, by.cookie, { title });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id;
}

describe("requirements and versions", () => {
  it("numbers codes REQ-<n>, refuses a taken code and lists by code number", async () => {
    const w = await world();
    const first = await create(w.mgr, w.projectId, { acceptance_criteria: "Visa is accepted." });
    expect(first).toMatchObject({
      code: "REQ-1",
      version: 1,
      status: "draft",
      approval_status: "not_requested",
      acceptance_criteria: "Visa is accepted.",
      created_by: { id: w.mgr.userId, name: "Mia Manager" },
      approved_version: null,
      tasks: [],
      can_edit: true,
      can_decide: true,
    });
    await create(w.mgr, w.projectId, { code: "REQ-9", title: "Refunds" });
    expect((await create(w.o, w.projectId, { title: "Receipts" })).code).toBe("REQ-10");
    await create(w.o, w.projectId, { code: "AUTH.1", title: "Sign in" });

    const taken = await call("POST", listUrl(w.projectId), w.mgr.cookie, { code: "REQ-9", title: "Again" });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error).toBe("code_taken");

    const list = await call("GET", listUrl(w.projectId), w.viewer.cookie);
    expect(list.statusCode).toBe(200);
    expect(list.json().items.map((r: { code: string }) => r.code)).toEqual([
      "AUTH.1",
      "REQ-1",
      "REQ-9",
      "REQ-10",
    ]);
    expect(list.json().items[1]).toMatchObject({ can_edit: false, can_decide: false, can_link: false });
    const found = await call("GET", listUrl(w.projectId, "?q=refund"), w.dev.cookie);
    expect(found.json().items.map((r: { code: string }) => r.code)).toEqual(["REQ-9"]);
  });

  it("makes every edit the next draft version and keeps the approved one unchanged (AC-11)", async () => {
    const w = await world();
    const r = await create(w.mgr, w.projectId, { description: "Visa only." });

    const edited = await patch(w.mgr, r.id, 1, { description: "Visa and Mastercard.", priority: "high" });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json()).toMatchObject({
      version: 2,
      status: "draft",
      approval_status: "not_requested",
      description: "Visa and Mastercard.",
      priority: "high",
      approved_version: null,
      change_request_required: false,
      can_decide: true,
    });
    const stale = await patch(w.mgr, r.id, 1, { description: "Any card." });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "version_conflict", current: { version: 2 } });
    expect((await call("PATCH", reqUrl(r.id), w.mgr.cookie, { title: "X" })).statusCode).toBe(400);
    // Nothing changed: no version.
    expect((await patch(w.mgr, r.id, 2, { priority: "high" })).json().version).toBe(2);

    const approved = await decide(w.o, r.id, 2, "approved", "Agreed with the client");
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.json()).toMatchObject({
      status: "approved",
      approval_status: "approved",
      version: 2,
      approved_version: 2,
      change_request_required: true,
      can_decide: false,
    });
    // From now on the content changes only through a change request (T-081, BR-011, OQ-176).
    const locked = await patch(w.mgr, r.id, 2, { description: "Any card." });
    expect(locked.statusCode).toBe(409);
    expect(locked.json().error).toBe("change_request_required");

    const v1 = await call("GET", reqUrl(r.id, "/versions/1"), w.viewer.cookie);
    expect(v1.json()).toMatchObject({
      version: 1,
      description: "Visa only.",
      status: "draft",
      approval_status: "not_requested",
      approved_by: null,
      changed_by: { id: w.mgr.userId },
      changed_fields: ["title", "description"],
    });
    const v2 = await call("GET", reqUrl(r.id, "/versions/2"), w.viewer.cookie);
    expect(v2.json()).toMatchObject({
      version: 2,
      description: "Visa and Mastercard.",
      status: "approved",
      approval_status: "approved",
      approved_by: { id: w.o.userId, name: "Olive Owner" },
    });
    expect(v2.json().approved_at).not.toBeNull();

    const versions = await call("GET", reqUrl(r.id, "/versions"), w.viewer.cookie);
    expect(versions.json().total).toBe(2);
    expect(versions.json().items.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect(versions.json().items[0].changed_fields).toEqual(["description", "priority"]);

    const diff = await call("GET", reqUrl(r.id, "/diff?from=1&to=2"), w.viewer.cookie);
    expect(diff.statusCode).toBe(200);
    expect(diff.json().fields.description).toEqual([
      { op: "delete", text: "Visa only." },
      { op: "insert", text: "Visa and Mastercard." },
    ]);
    expect(diff.json().fields.title).toEqual([{ op: "equal", text: "Pay by card" }]);
    expect((await call("GET", reqUrl(r.id, "/diff?from=1&to=7"), w.viewer.cookie)).statusCode).toBe(404);

    // The database refuses any change to the approved version, whoever asks.
    await expect(
      owner`update requirement_versions set description = 'Rewritten' where requirement_id = ${r.id} and version = 2`,
    ).rejects.toThrow(/requirement version 2 is approved and cannot change/);
  });

  it("decides once, on the latest version only, records the approval and audits it", async () => {
    const w = await world();
    const r = await create(w.mgr, w.projectId);
    await patch(w.mgr, r.id, 1, { acceptance_criteria: "Declines are retried once." });

    const superseded = await decide(w.mgr, r.id, 1, "approved");
    expect(superseded.statusCode).toBe(409);
    expect(superseded.json().error).toBe("version_superseded");
    expect((await decide(w.mgr, r.id, 5, "approved")).statusCode).toBe(404);

    const rejected = await decide(w.mgr, r.id, 2, "rejected", "Retry twice");
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect(rejected.json()).toMatchObject({
      status: "draft",
      approval_status: "rejected",
      approved_version: null,
    });
    const again = await decide(w.o, r.id, 2, "approved");
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("already_decided");

    const v3 = await patch(w.mgr, r.id, 2, { acceptance_criteria: "Declines are retried twice." });
    expect(v3.json()).toMatchObject({ version: 3, approval_status: "not_requested" });
    expect((await decide(w.mgr, r.id, 3, "approved")).statusCode).toBe(200);

    const recorded = await owner`select entity_version, status, approver_id, comment from approvals
      where entity_type = 'requirement' and entity_id = ${r.id} order by entity_version`;
    expect(recorded.map((a) => ({ ...a }))).toEqual([
      { entity_version: 2, status: "rejected", approver_id: w.mgr.userId, comment: "Retry twice" },
      { entity_version: 3, status: "approved", approver_id: w.mgr.userId, comment: null },
    ]);
    const audited = await owner`select action, actor_id, after from audit_log
      where target_type = 'requirement' and target_id = ${r.id} order by created_at`;
    expect(audited.map((a) => a.action)).toEqual(["requirement.rejected", "requirement.approved"]);
    expect(audited[0]).toMatchObject({
      actor_id: w.mgr.userId,
      after: { version: 2, comment: "Retry twice" },
    });
  });

  it("sets implemented, verified and obsolete without a new version", async () => {
    const w = await world();
    const r = await create(w.mgr, w.projectId);
    const early = await patch(w.mgr, r.id, 1, { status: "implemented" });
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toBe("not_approved");
    const both = await patch(w.mgr, r.id, 1, { status: "obsolete", title: "New" });
    expect(both.statusCode).toBe(400);

    await decide(w.mgr, r.id, 1, "approved");
    const implemented = await patch(w.mgr, r.id, 1, { status: "implemented" });
    expect(implemented.json()).toMatchObject({
      status: "implemented",
      version: 1,
      approval_status: "approved",
    });
    expect((await patch(w.mgr, r.id, 1, { status: "verified" })).json().status).toBe("verified");
    // The approved content changes only through a change request (T-081, OQ-176); statuses still change.
    expect((await patch(w.mgr, r.id, 1, { title: "Pay by any card" })).json().error).toBe(
      "change_request_required",
    );
    expect((await patch(w.mgr, r.id, 1, { status: "obsolete" })).json()).toMatchObject({
      status: "obsolete",
      version: 1,
    });
  });
});

describe("task links (AC-12)", () => {
  it("links tasks of the project, seen from the requirement and from the task", async () => {
    const w = await world();
    const r = await create(w.mgr, w.projectId);
    const other = await create(w.mgr, w.projectId, { title: "Receipts" });
    const t1 = await task(w.dev, w.projectId, "Card form");
    const t2 = await task(w.dev, w.projectId, "Charge the card");

    const linked = await call("PUT", reqUrl(r.id, `/tasks/${t1}`), w.dev.cookie);
    expect(linked.statusCode, linked.body).toBe(200);
    expect(linked.json().tasks).toMatchObject([{ id: t1, title: "Card form", status: "backlog" }]);
    expect((await call("PUT", reqUrl(r.id, `/tasks/${t1}`), w.dev.cookie)).json().tasks).toHaveLength(1);
    await call("PUT", reqUrl(r.id, `/tasks/${t2}`), w.mgr.cookie);
    await call("PUT", reqUrl(other.id, `/tasks/${t1}`), w.mgr.cookie);

    const detail = await call("GET", reqUrl(r.id), w.viewer.cookie);
    expect(detail.json()).toMatchObject({ linked_tasks: 2 });
    expect(detail.json().tasks.map((t: { title: string }) => t.title)).toEqual([
      "Card form",
      "Charge the card",
    ]);

    const fromTask = await call("GET", `/api/tasks/${t1}/requirements`, w.viewer.cookie);
    expect(fromTask.statusCode).toBe(200);
    expect(fromTask.json()).toMatchObject({
      can_link: false,
      items: [
        { id: r.id, code: "REQ-1", title: "Pay by card", status: "draft" },
        { id: other.id, code: "REQ-2", title: "Receipts" },
      ],
    });
    expect((await call("GET", `/api/tasks/${t1}/requirements`, w.dev.cookie)).json().can_link).toBe(true);

    // The context engine names the explicit link.
    const context = await call(
      "GET",
      `/api/projects/${w.projectId}/context/requirements?task_id=${t2}`,
      w.dev.cookie,
    );
    expect(context.statusCode, context.body).toBe(200);
    expect(context.json().items).toMatchObject([{ code: "REQ-1", related_by: ["link"] }]);

    expect((await call("DELETE", reqUrl(r.id, `/tasks/${t1}`), w.dev.cookie)).statusCode).toBe(204);
    expect((await call("DELETE", reqUrl(r.id, `/tasks/${t1}`), w.dev.cookie)).statusCode).toBe(404);
    const after = await call("GET", `/api/tasks/${t1}/requirements`, w.dev.cookie);
    expect(after.json().items.map((i: { code: string }) => i.code)).toEqual(["REQ-2"]);
  });

  it("refuses a task of another project and a role that does not write tasks", async () => {
    const w = await world();
    const r = await create(w.mgr, w.projectId);
    const t = await task(w.dev, w.projectId, "Card form");
    const otherProject = await call("POST", "/api/projects", w.o.cookie, {
      organization_id: w.orgId,
      name: "Back office",
      visibility: "organization",
    });
    const elsewhere = await task(w.o, otherProject.json().id, "Elsewhere");
    expect((await call("PUT", reqUrl(r.id, `/tasks/${elsewhere}`), w.o.cookie)).statusCode).toBe(404);
    expect((await call("PUT", reqUrl(r.id, `/tasks/${randomUUID()}`), w.o.cookie)).statusCode).toBe(404);
    expect((await call("PUT", reqUrl(r.id, `/tasks/${t}`), w.viewer.cookie)).statusCode).toBe(403);
    expect((await call("DELETE", reqUrl(r.id, `/tasks/${t}`), w.viewer.cookie)).statusCode).toBe(403);
  });
});

describe("permissions and isolation", () => {
  it("lets admins and managers edit, admins, managers decide, not designers; others read", async () => {
    const w = await world();
    const r = await create(w.o, w.projectId);
    for (const who of [w.dev, w.designer, w.viewer]) {
      const created = await call("POST", listUrl(w.projectId), who.cookie, { title: "Mine" });
      expect(created.statusCode).toBe(403);
      expect((await patch(who, r.id, 1, { title: "Mine" })).statusCode).toBe(403);
      expect((await decide(who, r.id, 1, "approved")).statusCode).toBe(403);
      expect((await call("GET", reqUrl(r.id), who.cookie)).json().can_decide).toBe(false);
      expect((await call("GET", reqUrl(r.id, "/versions"), who.cookie)).statusCode).toBe(200);
    }
  });

  it("answers 404 outside the project and the organization", async () => {
    const w = await world();
    const r = await create(w.mgr, w.projectId);
    for (const who of [w.m, w.stranger]) {
      expect((await call("GET", listUrl(w.projectId), who.cookie)).statusCode).toBe(404);
      for (const path of ["", "/versions", "/versions/1", "/diff?from=1&to=1"]) {
        expect((await call("GET", reqUrl(r.id, path), who.cookie)).statusCode, path).toBe(404);
      }
      expect((await patch(who, r.id, 1, { title: "Hijacked" })).statusCode).toBe(404);
      expect((await decide(who, r.id, 1, "approved")).statusCode).toBe(404);
    }
    expect((await call("GET", reqUrl(randomUUID()), w.o.cookie)).statusCode).toBe(404);
    expect((await call("GET", reqUrl(r.id))).statusCode).toBe(401);
  });
});
