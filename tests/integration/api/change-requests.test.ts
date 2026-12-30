// Change requests and approvals (T-081, FR-5.8, FR-5.9, FR-2.9, BR-011, AC-24; OQ-176 – OQ-178) against real
// PostgreSQL: an approved requirement changes only through an approved change request, whose approval makes the
// next version and keeps the original unchanged and viewable; the workflow's refusals; approvals asked of the
// organization and of a client; a client with `approval` reads approved requirements, raises change requests and
// decides approvals asked of it, audited in the project's organization; a share without `approval`, a `read_only`
// one, a revoked one and every internal role without the right are refused, by the API and by the database.
import { randomBytes, randomUUID } from "node:crypto";
import { type AuthConfig, buildServer, CaptureMailer } from "@pip/api/server";
import { createDatabase, createSql, withShare } from "@pip/db";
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
  by?: Account,
  payload?: object,
  headers: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers,
    ...(by ? { cookies: { pip_session: by.cookie } } : {}),
    ...(payload ? { payload } : {}),
  });
}

/** Acme's project: owner, manager, developer, designer, viewer; Globex (Cleo) is the client. */
async function world() {
  const o = await signUp("Olive Owner");
  const [mgr, dev, designer, viewer, client] = await Promise.all([
    signUp("Paul Manager"),
    signUp("Dev Developer"),
    signUp("Dee Designer"),
    signUp("Vic Viewer"),
    signUp("Cleo Client"),
  ]);
  const acme = o.orgId;
  for (const who of [mgr, dev, designer, viewer]) {
    await owner`insert into organization_members (organization_id, user_id, role, status)
      values (${acme}, ${who.userId}, 'member', 'active')`;
  }
  const res = await call("POST", "/api/projects", o, {
    organization_id: acme,
    name: "Checkout",
    visibility: "members",
  });
  expect(res.statusCode).toBe(201);
  const projectId = res.json().id as string;
  for (const [who, role] of [
    [mgr, "manager"],
    [dev, "developer"],
    [designer, "designer"],
    [viewer, "viewer"],
  ] as const) {
    await owner`insert into project_members (organization_id, project_id, user_id, role)
      values (${acme}, ${projectId}, ${who.userId}, ${role})`;
  }
  const [milestone] = await owner`insert into milestones (organization_id, project_id, name, status, position)
    values (${acme}, ${projectId}, 'Launch', 'active', 0) returning id`;
  return { o, mgr, dev, designer, viewer, client, acme, projectId, milestoneId: milestone?.id as string };
}
type World = Awaited<ReturnType<typeof world>>;

/** The database refuses the statement: drizzle wraps the PostgreSQL error, whose message is the cause's. */
async function dbRefuses(run: Promise<unknown>, message: RegExp) {
  const err = await run.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, "the statement should fail").not.toBeNull();
  expect(String((err as { cause?: { message?: string } }).cause?.message ?? err)).toMatch(message);
}

const crUrl = (id: string, extra = "") => `/api/change-requests/${id}${extra}`;
const portalUrl = (w: World, extra = "") => `/api/portal/projects/${w.projectId}${extra}`;

/** A requirement, approved at version 1 unless `approve` is false. */
async function requirement(w: World, body: object = {}, approve = true) {
  const res = await call("POST", `/api/projects/${w.projectId}/requirements`, w.mgr, {
    title: "Pay by card",
    description: "Visa only.",
    acceptance_criteria: "Declines are retried once.",
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  const r = res.json();
  if (approve) {
    const ok = await call("POST", `/api/requirements/${r.id}/versions/1/decision`, w.o, {
      decision: "approved",
    });
    expect(ok.statusCode, ok.body).toBe(200);
  }
  return r as { id: string; code: string };
}

async function raise(w: World, requirementId: string, body: object = {}, by: Account = w.mgr) {
  return call("POST", `/api/projects/${w.projectId}/change-requests`, by, {
    requirement_id: requirementId,
    title: "Retry twice",
    reason: "Banks decline the first try",
    impact: [{ entity_type: "task", note: "Retry job" }],
    proposed: { acceptance_criteria: "Declines are retried twice." },
    ...body,
  });
}

async function share(w: World, permissions: string[]) {
  const res = await call("POST", `/api/projects/${w.projectId}/shares`, w.mgr, {
    organization_slug: w.client.orgSlug,
    permissions,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string };
}

describe("an approved requirement changes only through an approved change request (FR-5.9, BR-011)", () => {
  it("approval makes the next version, approved; the original stays unchanged and viewable", async () => {
    const w = await world();
    const r = await requirement(w);

    // A direct edit of the approved requirement is refused (OQ-176); statuses are still set directly.
    const edit = await call(
      "PATCH",
      `/api/requirements/${r.id}`,
      w.mgr,
      { description: "Any card." },
      {
        "if-match": "1",
      },
    );
    expect(edit.statusCode).toBe(409);
    expect(edit.json().error).toBe("change_request_required");
    const detail = await call("GET", `/api/requirements/${r.id}`, w.dev);
    expect(detail.json()).toMatchObject({
      change_request_required: true,
      can_propose_change: false,
      can_request_approval: false,
    });
    expect((await call("GET", `/api/requirements/${r.id}`, w.mgr)).json()).toMatchObject({
      can_propose_change: true,
      can_request_approval: true,
    });

    const created = await raise(w, r.id);
    expect(created.statusCode, created.body).toBe(201);
    const cr = created.json();
    expect(cr).toMatchObject({
      code: "CR-1",
      requirement: { id: r.id, code: r.code, title: "Pay by card" },
      status: "draft",
      base_version: 1,
      created_by: { id: w.mgr.userId, name: "Paul Manager" },
      created_via: "user",
      proposed: { acceptance_criteria: "Declines are retried twice." },
      impact: [{ entity_type: "task", note: "Retry job" }],
      decision: null,
      resulting_version: null,
      can_edit: true,
      can_decide: false,
    });
    // A draft is not decided.
    const early = await call("POST", crUrl(cr.id, "/decision"), w.o, { decision: "approved" });
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toBe("not_submitted");

    const submitted = await call("POST", crUrl(cr.id, "/submit"), w.mgr);
    expect(submitted.json()).toMatchObject({ status: "submitted", can_decide: true });
    // The submission asks the organization for a decision: one pending internal approval.
    const pending = await call("GET", `/api/projects/${w.projectId}/approvals?entity_id=${cr.id}`, w.dev);
    expect(pending.json().items).toMatchObject([
      {
        entity_type: "change_request",
        approval_type: "internal",
        status: "pending",
        target: { code: "CR-1" },
      },
    ]);
    // Still unchanged while it waits (AC-24).
    expect((await call("GET", `/api/requirements/${r.id}`, w.dev)).json()).toMatchObject({ version: 1 });

    const approved = await call("POST", crUrl(cr.id, "/decision"), w.mgr, {
      decision: "approved",
      comment: "Agreed with Globex",
    });
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.json()).toMatchObject({
      status: "approved",
      resulting_version: 2,
      decision: { status: "approved", by: { id: w.mgr.userId }, comment: "Agreed with Globex" },
      can_edit: false,
      can_decide: false,
    });

    const after = await call("GET", `/api/requirements/${r.id}`, w.viewer);
    expect(after.json()).toMatchObject({
      version: 2,
      status: "approved",
      approval_status: "approved",
      approved_version: 2,
      description: "Visa only.",
      acceptance_criteria: "Declines are retried twice.",
    });
    const v1 = await call("GET", `/api/requirements/${r.id}/versions/1`, w.viewer);
    expect(v1.json()).toMatchObject({
      version: 1,
      acceptance_criteria: "Declines are retried once.",
      approval_status: "approved",
      approved_by: { id: w.o.userId },
    });
    const v2 = await call("GET", `/api/requirements/${r.id}/versions/2`, w.viewer);
    expect(v2.json()).toMatchObject({
      version: 2,
      approval_status: "approved",
      approved_by: { id: w.mgr.userId },
      changed_fields: ["acceptance_criteria"],
    });
    const [link] = await owner`select change_request_id from requirement_versions
      where requirement_id = ${r.id} and version = 2`;
    expect(link?.change_request_id).toBe(cr.id);
    const [settled] = await owner`select status, approver_id, comment from approvals
      where entity_type = 'change_request' and entity_id = ${cr.id}`;
    expect({ ...settled }).toEqual({
      status: "approved",
      approver_id: w.mgr.userId,
      comment: "Agreed with Globex",
    });

    const again = await call("POST", crUrl(cr.id, "/decision"), w.o, { decision: "rejected" });
    expect(again.json().error).toBe("already_decided");
    expect((await call("POST", crUrl(cr.id, "/withdraw"), w.mgr)).json().error).toBe("not_open");
    expect((await call("PATCH", crUrl(cr.id), w.mgr, { title: "X" })).json().error).toBe("not_open");
  });

  it("refuses what the workflow does not allow and rejects without touching the requirement", async () => {
    const w = await world();
    const draft = await requirement(w, {}, false);
    const notApproved = await raise(w, draft.id);
    expect(notApproved.statusCode).toBe(409);
    expect(notApproved.json().error).toBe("not_approved");
    expect((await raise(w, randomUUID())).statusCode).toBe(404);

    const r = await requirement(w);
    const empty = (await raise(w, r.id, { proposed: null, submit: true })).json();
    expect(empty.status).toBe("submitted");
    const nothing = await call("POST", crUrl(empty.id, "/decision"), w.mgr, { decision: "approved" });
    expect(nothing.json().error).toBe("nothing_proposed");

    // Two proposals from the same version: the second is stale once the first is approved.
    const first = (await raise(w, r.id, { submit: true })).json();
    const second = (await raise(w, r.id, { submit: true, proposed: { priority: "high" } })).json();
    expect([first.code, second.code]).toEqual(["CR-2", "CR-3"]);
    expect(
      (await call("POST", crUrl(first.id, "/decision"), w.mgr, { decision: "approved" })).statusCode,
    ).toBe(200);
    const stale = await call("POST", crUrl(second.id, "/decision"), w.mgr, { decision: "approved" });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe("version_superseded");
    // Editing the proposal starts it from the latest version again.
    const rebased = await call("PATCH", crUrl(second.id), w.mgr, { proposed: { priority: "high" } });
    expect(rebased.json()).toMatchObject({ base_version: 2, status: "submitted" });
    expect(
      (await call("POST", crUrl(second.id, "/decision"), w.mgr, { decision: "approved" })).json(),
    ).toMatchObject({ resulting_version: 3 });

    const rejected = (await raise(w, r.id, { submit: true, proposed: { title: "Pay by anything" } })).json();
    const no = await call("POST", crUrl(rejected.id, "/decision"), w.o, {
      decision: "rejected",
      comment: "No",
    });
    expect(no.json()).toMatchObject({
      status: "rejected",
      resulting_version: null,
      decision: { comment: "No" },
    });
    expect((await call("GET", `/api/requirements/${r.id}`, w.dev)).json()).toMatchObject({
      version: 3,
      title: "Pay by card",
      priority: "high",
    });

    const withdrawn = (await raise(w, r.id, { submit: true })).json();
    expect((await call("POST", crUrl(withdrawn.id, "/withdraw"), w.mgr)).json().status).toBe("withdrawn");
    const [approval] = await owner`select status from approvals where entity_id = ${withdrawn.id}`;
    expect(approval?.status).toBe("withdrawn");

    const list = await call("GET", `/api/projects/${w.projectId}/change-requests?status=approved`, w.viewer);
    expect(
      list
        .json()
        .items.map((c: { code: string }) => c.code)
        .sort(),
    ).toEqual(["CR-2", "CR-3"]);
    const forReq = await call(
      "GET",
      `/api/projects/${w.projectId}/change-requests?requirement_id=${r.id}`,
      w.dev,
    );
    expect(forReq.json().total).toBe(5);
  });

  it("lets only owners, admins and managers raise and decide; every project role reads", async () => {
    const w = await world();
    const r = await requirement(w);
    for (const who of [w.dev, w.designer, w.viewer]) {
      expect((await raise(w, r.id, {}, who)).statusCode).toBe(403);
    }
    const cr = (await raise(w, r.id, { submit: true })).json();
    for (const who of [w.dev, w.designer, w.viewer]) {
      const read = await call("GET", crUrl(cr.id), who);
      expect(read.statusCode).toBe(200);
      expect(read.json()).toMatchObject({ can_edit: false, can_decide: false });
      expect((await call("POST", crUrl(cr.id, "/decision"), who, { decision: "approved" })).statusCode).toBe(
        403,
      );
      expect((await call("PATCH", crUrl(cr.id), who, { title: "X" })).statusCode).toBe(403);
      expect((await call("POST", crUrl(cr.id, "/withdraw"), who)).statusCode).toBe(403);
    }
    // Outside the organization, the change request does not exist.
    expect((await call("GET", crUrl(cr.id), w.client)).statusCode).toBe(404);
    expect(
      (await call("POST", crUrl(cr.id, "/decision"), w.client, { decision: "approved" })).statusCode,
    ).toBe(404);
  });
});

describe("approvals asked of the organization and of a client (OQ-177)", () => {
  it("marks an internal request pending; the requirement decision settles it; withdrawing undoes it", async () => {
    const w = await world();
    const r = await requirement(w, {}, false);
    const asked = await call("POST", `/api/projects/${w.projectId}/approvals`, w.mgr, {
      entity_type: "requirement",
      entity_id: r.id,
      approval_type: "internal",
    });
    expect(asked.statusCode, asked.body).toBe(201);
    expect(asked.json()).toMatchObject({
      entity_version: 1,
      status: "pending",
      requested_by: { id: w.mgr.userId },
      target: { code: r.code, title: "Pay by card" },
      can_withdraw: true,
    });
    expect((await call("GET", `/api/requirements/${r.id}`, w.dev)).json()).toMatchObject({
      status: "in_review",
      approval_status: "pending",
    });
    const twice = await call("POST", `/api/projects/${w.projectId}/approvals`, w.mgr, {
      entity_type: "requirement",
      entity_id: r.id,
      approval_type: "internal",
    });
    expect(twice.json().error).toBe("already_requested");
    expect(
      (
        await call("POST", `/api/projects/${w.projectId}/approvals`, w.dev, {
          entity_type: "requirement",
          entity_id: r.id,
          approval_type: "internal",
        })
      ).statusCode,
    ).toBe(403);

    const withdrawn = await call("POST", `/api/approvals/${asked.json().id}/withdraw`, w.mgr);
    expect(withdrawn.json().status).toBe("withdrawn");
    expect((await call("GET", `/api/requirements/${r.id}`, w.dev)).json()).toMatchObject({
      status: "draft",
      approval_status: "not_requested",
    });

    const again = await call("POST", `/api/projects/${w.projectId}/approvals`, w.mgr, {
      entity_type: "requirement",
      entity_id: r.id,
      approval_type: "internal",
    });
    await call("POST", `/api/requirements/${r.id}/versions/1/decision`, w.o, { decision: "approved" });
    const rows = await owner`select id, status, approver_id from approvals
      where entity_type = 'requirement' and entity_id = ${r.id} order by created_at`;
    expect(rows.map((a) => ({ ...a }))).toEqual([
      { id: asked.json().id, status: "withdrawn", approver_id: null },
      { id: again.json().id, status: "approved", approver_id: w.o.userId },
    ]);
  });
});

describe("clients submit approvals and change requests (AC-24, OQ-178)", () => {
  it("reads approved requirements, raises a change request and decides an approval asked of it", async () => {
    const w = await world();
    const r = await requirement(w);
    const draft = await requirement(w, { title: "Internal draft" }, false);
    await share(w, ["approval"]);

    const reqs = await call("GET", portalUrl(w, "/requirements"), w.client);
    expect(reqs.statusCode, reqs.body).toBe(200);
    expect(reqs.json().items).toEqual([
      expect.objectContaining({ id: r.id, code: r.code, version: 1, title: "Pay by card" }),
    ]);

    // A change request "Retry twice" against the requirement: submitted at once, authored by Cleo.
    const raised = await call("POST", portalUrl(w, "/change-requests"), w.client, {
      requirement_id: r.id,
      title: "Retry twice",
      reason: "Our bank declines the first try",
      proposed: { acceptance_criteria: "Declines are retried twice." },
    });
    expect(raised.statusCode, raised.body).toBe(201);
    const cr = raised.json();
    expect(cr).toMatchObject({ code: "CR-1", status: "submitted", requirement_id: r.id });
    // Not against a requirement the client cannot read.
    const hidden = await call("POST", portalUrl(w, "/change-requests"), w.client, {
      requirement_id: draft.id,
      title: "Peek",
    });
    expect(hidden.statusCode).toBe(404);

    // Paul sees it for decision; the requirement does not change until it is accepted.
    const seen = await call("GET", crUrl(cr.id), w.mgr);
    expect(seen.json()).toMatchObject({
      created_by: { id: w.client.userId, name: "Cleo Client" },
      created_via: "share",
      status: "submitted",
      can_decide: true,
    });
    expect((await call("GET", `/api/requirements/${r.id}`, w.mgr)).json().version).toBe(1);
    const [stored] = await owner`select organization_id, created_by from change_requests where id = ${cr.id}`;
    expect({ ...stored }).toEqual({ organization_id: w.acme, created_by: w.client.userId });
    expect(
      (await call("POST", crUrl(cr.id, "/decision"), w.mgr, { decision: "approved" })).json(),
    ).toMatchObject({ status: "approved", resulting_version: 2 });

    // Paul asks Globex to approve the new version; Cleo approves it in the portal.
    const asked = await call("POST", `/api/projects/${w.projectId}/approvals`, w.mgr, {
      entity_type: "requirement",
      entity_id: r.id,
      approval_type: "client",
    });
    expect(asked.statusCode, asked.body).toBe(201);
    const approvalId = asked.json().id as string;
    const portal = await call("GET", portalUrl(w), w.client);
    expect(portal.json().pending_approvals).toEqual([
      expect.objectContaining({
        id: approvalId,
        entity_type: "requirement",
        requirement: { id: r.id, code: r.code, title: "Pay by card", version: 2 },
      }),
    ]);
    const one = await call("GET", portalUrl(w, `/approvals/${approvalId}`), w.client);
    expect(one.json()).toMatchObject({
      status: "pending",
      requirement: { version: 2, acceptance_criteria: "Declines are retried twice." },
    });
    const decided = await call("POST", portalUrl(w, `/approvals/${approvalId}/decision`), w.client, {
      decision: "approved",
      comment: "Fine by us",
    });
    expect(decided.statusCode, decided.body).toBe(200);
    expect(decided.json()).toMatchObject({ status: "approved", comment: "Fine by us" });
    const twice = await call("POST", portalUrl(w, `/approvals/${approvalId}/decision`), w.client, {
      decision: "rejected",
    });
    expect(twice.json().error).toBe("already_decided");
    // The client's sign-off is recorded; it changes nothing of the requirement.
    const internal = await call("GET", `/api/projects/${w.projectId}/approvals?approval_type=client`, w.mgr);
    expect(internal.json().items).toMatchObject([
      { id: approvalId, status: "approved", approver: { id: w.client.userId, name: "Cleo Client" } },
    ]);
    expect((await call("GET", `/api/requirements/${r.id}`, w.mgr)).json().version).toBe(2);

    // Audited in Acme's log, with Cleo as the author.
    const audited = await owner`select organization_id, action, actor_type, actor_id, target_id from audit_log
      where project_id = ${w.projectId} and action like any (array['change_request.%', 'approval.%'])
      order by action`;
    // Entries of one transaction share its timestamp: compared by action.
    expect(audited.map((a) => [a.action, a.actor_id])).toEqual([
      ["approval.approved", w.client.userId],
      ["approval.requested", w.mgr.userId],
      ["change_request.approved", w.mgr.userId],
      ["change_request.created", w.client.userId],
      ["change_request.submitted", w.client.userId],
    ]);
    expect(new Set(audited.map((a) => a.organization_id))).toEqual(new Set([w.acme]));
    expect(new Set(audited.map((a) => a.actor_type))).toEqual(new Set(["user"]));
  });

  it("refuses a share without approval, a read-only one and a revoked one; the database agrees", async () => {
    const w = await world();
    const r = await requirement(w);
    const s = await share(w, ["task_visibility"]);
    const body = { requirement_id: r.id, title: "Retry twice" };
    const asked = await call("POST", `/api/projects/${w.projectId}/approvals`, w.mgr, {
      entity_type: "deliverable",
      entity_id: w.milestoneId,
      approval_type: "client",
    });
    expect(asked.statusCode, asked.body).toBe(201);
    const approvalId = asked.json().id as string;

    expect((await call("POST", portalUrl(w, "/change-requests"), w.client, body)).statusCode).toBe(403);
    expect((await call("GET", portalUrl(w, "/requirements"), w.client)).statusCode).toBe(403);
    const noFlag = await call("POST", portalUrl(w, `/approvals/${approvalId}/decision`), w.client, {
      decision: "approved",
    });
    expect(noFlag.statusCode).toBe(403);

    await call("PATCH", `/api/projects/${w.projectId}/shares/${s.id}`, w.mgr, {
      permissions: ["approval", "read_only"],
    });
    // Read-only: reads, never writes.
    expect((await call("GET", portalUrl(w, "/requirements"), w.client)).statusCode).toBe(200);
    expect((await call("POST", portalUrl(w, "/change-requests"), w.client, body)).statusCode).toBe(403);
    expect(
      (
        await call("POST", portalUrl(w, `/approvals/${approvalId}/decision`), w.client, {
          decision: "approved",
        })
      ).statusCode,
    ).toBe(403);
    // The database refuses the same writes even when asked directly.
    const ctx = { orgId: w.client.orgId, userId: w.client.userId, projectId: w.projectId };
    await dbRefuses(
      withShare(db, ctx, (tx) =>
        tx.execute(sql`insert into change_requests (organization_id, project_id, code, requirement_id, title,
          status, created_via) values (${w.acme}, ${w.projectId}, 'CR-99', ${r.id}, 'Sneaky', 'submitted', 'share')`),
      ),
      /row-level security/,
    );
    const touched = await withShare(db, ctx, (tx) =>
      tx.execute(sql`update approvals set status = 'approved', approver_id = ${w.client.userId},
        decided_at = now() where id = ${approvalId} returning id`),
    );
    expect(touched).toHaveLength(0);

    await call("PATCH", `/api/projects/${w.projectId}/shares/${s.id}`, w.mgr, { permissions: ["approval"] });
    // A client never re-points an approval, even with the right to decide it.
    await dbRefuses(
      withShare(db, ctx, (tx) =>
        tx.execute(sql`update approvals set entity_id = ${r.id}, status = 'approved',
          approver_id = ${w.client.userId}, decided_at = now() where id = ${approvalId}`),
      ),
      /changes nothing else/,
    );
    // Nor raises a draft, nor writes as another organization's member.
    await dbRefuses(
      withShare(db, ctx, (tx) =>
        tx.execute(sql`insert into change_requests (organization_id, project_id, code, requirement_id, title,
          status, created_via) values (${w.acme}, ${w.projectId}, 'CR-98', ${r.id}, 'Draft', 'draft', 'share')`),
      ),
      /row-level security/,
    );
    const deliverable = await call("POST", portalUrl(w, `/approvals/${approvalId}/decision`), w.client, {
      decision: "rejected",
    });
    expect(deliverable.json()).toMatchObject({
      status: "rejected",
      milestone: { id: w.milestoneId, name: "Launch" },
    });

    await call("DELETE", `/api/projects/${w.projectId}/shares/${s.id}`, w.mgr);
    expect((await call("POST", portalUrl(w, "/change-requests"), w.client, body)).statusCode).toBe(404);
    expect((await call("GET", portalUrl(w, "/requirements"), w.client)).statusCode).toBe(404);
  });
});
