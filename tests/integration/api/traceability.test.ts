// Traceability chain API (T-085, FR-5.10; OQ-184 – OQ-187) against real PostgreSQL: every link type read into its
// step, gaps for what is missing, specification links (type, project, visibility, permission), cancelled tasks, the
// version client acceptance is judged on, and tenant isolation.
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
      password: "correct horse battery",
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

function call(method: "GET" | "POST" | "PUT" | "DELETE", url: string, cookie?: string, payload?: object) {
  return app.inject({
    method,
    url,
    ...(cookie ? { cookies: { pip_session: cookie } } : {}),
    ...(payload ? { payload } : {}),
  });
}

const traceUrl = (id: string) => `/api/requirements/${id}/trace`;
const specUrl = (id: string, documentId: string) => `/api/requirements/${id}/specifications/${documentId}`;
const stepsOf = (body: { steps: { step: string; state: string }[] }) =>
  Object.fromEntries(body.steps.map((s) => [s.step, s.state]));

/** Owner; a viewer of a `members` project; a member outside it; a stranger. A requirement with a task. */
async function world() {
  const o = await signUp("Olive Owner");
  const orgId = o.orgId;
  const [viewer, outsider, stranger] = await Promise.all([
    signUp("Vic Viewer"),
    signUp("Max Member"),
    signUp("Sam Stranger"),
  ]);
  for (const who of [viewer, outsider]) {
    await owner`insert into organization_members (organization_id, user_id, role, status)
      values (${orgId}, ${who.userId}, 'member', 'active')`;
  }
  const project = (
    await call("POST", "/api/projects", o.cookie, {
      organization_id: orgId,
      name: "Checkout",
      visibility: "members",
    })
  ).json();
  await owner`insert into project_members (organization_id, project_id, user_id, role)
    values (${orgId}, ${project.id}, ${viewer.userId}, 'viewer')`;
  const requirement = (
    await call("POST", `/api/projects/${project.id}/requirements`, o.cookie, {
      title: "Pay by card",
      acceptance_criteria: "Visa is accepted",
    })
  ).json();
  const task = (
    await call("POST", `/api/projects/${project.id}/tasks`, o.cookie, { title: "Card form" })
  ).json();
  expect(
    (await call("PUT", `/api/requirements/${requirement.id}/tasks/${task.id}`, o.cookie)).statusCode,
  ).toBe(200);
  const spec = (
    await call("POST", `/api/projects/${project.id}/documents`, o.cookie, {
      title: "Card payment spec",
      type: "specification",
      content: "# Card",
    })
  ).json();
  return {
    o,
    viewer,
    outsider,
    stranger,
    orgId,
    projectId: project.id as string,
    requirementId: requirement.id as string,
    taskId: task.id as string,
    specId: spec.id as string,
  };
}

describe("GET /api/requirements/:id/trace", () => {
  it("shows a gap at every step with nothing behind the requirement but a task without Git", async () => {
    const w = await world();
    const res = await call("GET", traceUrl(w.requirementId), w.viewer.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.steps.map((s: { step: string }) => s.step)).toEqual([
      "specification",
      "task",
      "code",
      "merged",
      "qa",
      "client_acceptance",
    ]);
    expect(stepsOf(body)).toEqual({
      specification: "gap",
      task: "done",
      code: "gap",
      merged: "gap",
      qa: "gap",
      client_acceptance: "gap",
    });
    expect(body.tasks).toMatchObject([
      { id: w.taskId, title: "Card form", counted: true, code: "gap", merged: "gap", qa: "gap" },
    ]);
    expect(body).toMatchObject({
      judged_version: 1,
      specifications: [],
      qa_results: [],
      client_approvals: [],
    });
    expect(body.can_link_specification).toBe(false);
  });

  it("reads every link type into its step: done end to end", async () => {
    const w = await world();
    expect((await call("PUT", specUrl(w.requirementId, w.specId), w.o.cookie)).statusCode).toBe(200);
    const [repo] =
      await owner`insert into repositories (organization_id, project_id, provider, external_id, url,
        default_branch) values (${w.orgId}, ${w.projectId}, 'github', ${`acme/${randomUUID()}`},
        'https://github.com/acme/pay', 'main') returning id`;
    const [pr] =
      await owner`insert into pull_requests (organization_id, project_id, repository_id, number, title,
        head_branch, base_branch, status, url, merged_at, merge_commit_sha)
      values (${w.orgId}, ${w.projectId}, ${repo?.id}, 42, 'Card form', 'feature/card', 'main', 'merged',
        'https://github.com/acme/pay/pull/42', now(), ${"a".repeat(40)}) returning id`;
    await owner`insert into task_pull_requests (organization_id, project_id, task_id, pull_request_id, source)
      values (${w.orgId}, ${w.projectId}, ${w.taskId}, ${pr?.id}, 'manual')`;
    await owner`insert into design_references (organization_id, project_id, title, url, requirement_id,
        approval_status) values (${w.orgId}, ${w.projectId}, 'Card screens', 'https://figma.com/file/x',
        ${w.requirementId}, 'pending')`;
    await owner`insert into qa_results (organization_id, project_id, task_id, title, test_status, result, tested_at)
      values (${w.orgId}, ${w.projectId}, ${w.taskId}, 'Visa', 'completed', 'failed', now() - interval '1 day'),
        (${w.orgId}, ${w.projectId}, ${w.taskId}, 'Visa', 'completed', 'passed', now())`;
    await owner`insert into approvals (organization_id, project_id, entity_type, entity_id, entity_version,
        approval_type, status, approver_id, decided_at)
      values (${w.orgId}, ${w.projectId}, 'requirement', ${w.requirementId}, 1, 'client', 'approved',
        ${w.o.userId}, now())`;

    const body = (await call("GET", traceUrl(w.requirementId), w.viewer.cookie)).json();
    expect(stepsOf(body)).toEqual({
      specification: "done",
      task: "done",
      code: "done",
      merged: "done",
      qa: "done",
      client_acceptance: "done",
    });
    expect(body.specifications).toMatchObject([{ id: w.specId, title: "Card payment spec" }]);
    expect(body.design_references).toMatchObject([{ title: "Card screens", approval_status: "pending" }]);
    expect(body.tasks[0]).toMatchObject({ code: "done", merged: "done", qa: "done" });
    expect(body.tasks[0].git.links).toMatchObject([{ type: "pull_request", ref: "#42", status: "merged" }]);
    expect(body.tasks[0].git.delivery.stage).toBe("merged");
    expect(body.qa_results.map((q: { result: string }) => q.result)).toEqual(["passed", "failed"]);
    expect(body.client_approvals).toMatchObject([
      { version: 1, status: "approved", approver: { name: "Olive Owner" } },
    ]);
  });

  it("judges client acceptance on the latest approved version", async () => {
    const w = await world();
    await owner`update requirement_versions set approval_status = 'approved', approved_at = now(),
        approved_by = ${w.o.userId} where requirement_id = ${w.requirementId} and version = 1`;
    await owner`insert into requirement_versions (organization_id, project_id, requirement_id, version, title,
        description, acceptance_criteria, status, approval_status, approved_at, approved_by)
      values (${w.orgId}, ${w.projectId}, ${w.requirementId}, 2, 'Pay by card', '', 'Visa and Mastercard',
        'approved', 'approved', now(), ${w.o.userId})`;
    await owner`update requirements set version = 2, status = 'approved', approval_status = 'approved'
      where id = ${w.requirementId}`;
    await owner`insert into approvals (organization_id, project_id, entity_type, entity_id, entity_version,
        approval_type, status, approver_id, decided_at)
      values (${w.orgId}, ${w.projectId}, 'requirement', ${w.requirementId}, 1, 'client', 'approved',
        ${w.o.userId}, now())`;
    const body = (await call("GET", traceUrl(w.requirementId), w.o.cookie)).json();
    expect(body.judged_version).toBe(2);
    expect(stepsOf(body).client_acceptance).toBe("gap");
  });

  it("shows a cancelled task without counting it", async () => {
    const w = await world();
    await owner`update tasks set status = 'cancelled' where id = ${w.taskId}`;
    const body = (await call("GET", traceUrl(w.requirementId), w.o.cookie)).json();
    expect(body.tasks).toMatchObject([{ id: w.taskId, counted: false }]);
    expect(stepsOf(body)).toMatchObject({ task: "gap", code: "gap", merged: "gap" });
  });

  it("is 404 outside the project, in another organization and without a session 401", async () => {
    const w = await world();
    expect((await call("GET", traceUrl(w.requirementId), w.outsider.cookie)).statusCode).toBe(404);
    expect((await call("GET", traceUrl(w.requirementId), w.stranger.cookie)).statusCode).toBe(404);
    expect((await call("GET", traceUrl(w.requirementId))).statusCode).toBe(401);
    expect((await call("GET", traceUrl(randomUUID()), w.o.cookie)).statusCode).toBe(404);
  });
});

describe("PUT/DELETE /api/requirements/:id/specifications/:documentId", () => {
  it("links a specification once, unlinks it, and 404s an unlink of nothing", async () => {
    const w = await world();
    const first = await call("PUT", specUrl(w.requirementId, w.specId), w.o.cookie);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ can_link_specification: true, specifications: [{ id: w.specId }] });
    const again = await call("PUT", specUrl(w.requirementId, w.specId), w.o.cookie);
    expect(again.json().specifications).toHaveLength(1);
    expect((await call("DELETE", specUrl(w.requirementId, w.specId), w.o.cookie)).statusCode).toBe(204);
    expect((await call("DELETE", specUrl(w.requirementId, w.specId), w.o.cookie)).statusCode).toBe(404);
    const body = (await call("GET", traceUrl(w.requirementId), w.o.cookie)).json();
    expect(body.specifications).toEqual([]);
  });

  it("refuses another type, another project's document and a viewer", async () => {
    const w = await world();
    const notes = (
      await call("POST", `/api/projects/${w.projectId}/documents`, w.o.cookie, {
        title: "Notes",
        type: "custom",
      })
    ).json();
    const typed = await call("PUT", specUrl(w.requirementId, notes.id), w.o.cookie);
    expect(typed.statusCode).toBe(400);
    expect(typed.json().error).toBe("validation_failed");

    const other = (
      await call("POST", "/api/projects", w.o.cookie, { organization_id: w.orgId, name: "Other" })
    ).json();
    const elsewhere = (
      await call("POST", `/api/projects/${other.id}/documents`, w.o.cookie, {
        title: "Other spec",
        type: "specification",
      })
    ).json();
    expect((await call("PUT", specUrl(w.requirementId, elsewhere.id), w.o.cookie)).statusCode).toBe(404);
    expect((await call("PUT", specUrl(w.requirementId, w.specId), w.viewer.cookie)).statusCode).toBe(403);
    expect((await call("PUT", specUrl(w.requirementId, w.specId), w.stranger.cookie)).statusCode).toBe(404);
  });

  it("leaves out a private specification of someone else", async () => {
    const w = await world();
    const mgr = await signUp("Mia Manager");
    await owner`insert into organization_members (organization_id, user_id, role, status)
      values (${w.orgId}, ${mgr.userId}, 'member', 'active')`;
    await owner`insert into project_members (organization_id, project_id, user_id, role)
      values (${w.orgId}, ${w.projectId}, ${mgr.userId}, 'manager')`;
    const mine = (
      await call("POST", `/api/projects/${w.projectId}/documents`, mgr.cookie, {
        title: "Draft spec",
        type: "specification",
        visibility: "private",
      })
    ).json();
    expect((await call("PUT", specUrl(w.requirementId, mine.id), mgr.cookie)).statusCode).toBe(200);
    expect((await call("PUT", specUrl(w.requirementId, mine.id), w.o.cookie)).statusCode).toBe(404);
    const seen = (await call("GET", traceUrl(w.requirementId), w.viewer.cookie)).json();
    expect(seen.specifications).toEqual([]);
    expect(stepsOf(seen).specification).toBe("gap");
    const own = (await call("GET", traceUrl(w.requirementId), mgr.cookie)).json();
    expect(own.specifications).toMatchObject([{ id: mine.id }]);
  });
});
