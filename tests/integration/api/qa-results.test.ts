// QA API (T-084, FR-6.4, FR-2.8, AC-22; OQ-013, OQ-162 – OQ-165) against real PostgreSQL: results recorded against a
// task and a requirement and seen from both, a completed result final, a bug filed once from a failed result and
// linked to its requirements, the queue of tasks ready for testing with acceptance criteria and pull requests,
// regressions, permissions and tenant isolation.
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

const resultsUrl = (projectId: string, query = "") => `/api/projects/${projectId}/qa-results${query}`;
const queueUrl = (projectId: string) => `/api/projects/${projectId}/qa/queue`;
const resultUrl = (id: string, extra = "") => `/api/qa-results/${id}${extra}`;

/** Owner; manager, developer, QA, viewer of a `members` project; a stranger in another organization. */
async function world() {
  const o = await signUp("Olive Owner");
  const orgId = o.orgId;
  const [mgr, dev, qa, viewer, stranger] = await Promise.all([
    signUp("Mia Manager"),
    signUp("Dev Developer"),
    signUp("Quinn Tester"),
    signUp("Vic Viewer"),
    signUp("Sam Stranger"),
  ]);
  for (const who of [mgr, dev, qa, viewer]) {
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
    [qa, "qa"],
    [viewer, "viewer"],
  ] as const) {
    await owner`insert into project_members (organization_id, project_id, user_id, role)
      values (${orgId}, ${project.id}, ${who.userId}, ${role})`;
  }
  return { o, mgr, dev, qa, viewer, stranger, orgId, projectId: project.id as string };
}

async function requirement(by: Account, projectId: string, title: string, criteria = ""): Promise<string> {
  const res = await call("POST", `/api/projects/${projectId}/requirements`, by.cookie, {
    title,
    acceptance_criteria: criteria,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id;
}

async function task(by: Account, projectId: string, title: string, status = "backlog"): Promise<string> {
  const res = await call("POST", `/api/projects/${projectId}/tasks`, by.cookie, { title, status });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id;
}

async function link(by: Account, requirementId: string, taskId: string) {
  const res = await call("PUT", `/api/requirements/${requirementId}/tasks/${taskId}`, by.cookie);
  expect(res.statusCode, res.body).toBeLessThan(300);
}

async function record(by: Account, projectId: string, body: object) {
  const res = await call("POST", resultsUrl(projectId), by.cookie, {
    title: "Pay with a valid card",
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

/** A pull request of `status` linked to the task (manual link). */
async function pullRequest(
  w: { orgId: string; projectId: string },
  taskId: string,
  number: number,
  status: string,
) {
  const [repo] =
    await owner`insert into repositories (organization_id, project_id, provider, external_id, url,
      default_branch)
    values (${w.orgId}, ${w.projectId}, 'github', ${`acme/api-${randomUUID()}`}, 'https://github.com/acme/api', 'main')
    returning id`;
  const [pr] =
    await owner`insert into pull_requests (organization_id, project_id, repository_id, number, title,
      head_branch, base_branch, status, url, merged_at)
    values (${w.orgId}, ${w.projectId}, ${repo?.id}, ${number}, ${`PR ${number}`}, ${`feature/${number}`}, 'main',
      ${status}, ${`https://github.com/acme/api/pull/${number}`}, ${status === "merged" ? new Date() : null})
    returning id`;
  await owner`insert into task_pull_requests (organization_id, project_id, task_id, pull_request_id, source)
    values (${w.orgId}, ${w.projectId}, ${taskId}, ${pr?.id}, 'manual')`;
  return pr?.id as string;
}

describe("record QA results (AC-22, FR-2.8)", () => {
  it("records a result against a task and a requirement, seen from both, with tester and time", async () => {
    const w = await world();
    const reqId = await requirement(w.o, w.projectId, "Pay by card", "- A valid card is charged once");
    const taskId = await task(w.o, w.projectId, "Card form", "in_review");
    const r = await record(w.qa, w.projectId, {
      task_id: taskId,
      requirement_id: reqId,
      result: "passed",
      notes: "Charged once.",
    });
    expect(r).toMatchObject({
      title: "Pay with a valid card",
      test_status: "completed",
      result: "passed",
      notes: "Charged once.",
      task: { id: taskId, title: "Card form", status: "in_review", type: "task" },
      requirement: { id: reqId, code: "REQ-1", title: "Pay by card" },
      bug: null,
      regression: false,
      tester: { id: w.qa.userId, name: "Quinn Tester" },
      version: 1,
      can_edit: false,
      can_file_bug: false,
    });
    expect(r.tested_at).not.toBeNull();

    // Traceability: the result shows from the task and from the requirement, to every project role (OQ-164).
    for (const query of [`?task_id=${taskId}`, `?requirement_id=${reqId}`]) {
      const listed = await call("GET", resultsUrl(w.projectId, query), w.viewer.cookie);
      expect(listed.statusCode, listed.body).toBe(200);
      expect(listed.json()).toMatchObject({ total: 1, items: [{ id: r.id, can_edit: false }] });
    }
    const one = await call("GET", resultUrl(r.id), w.dev.cookie);
    expect(one.statusCode).toBe(200);
    expect(one.json()).toMatchObject({ id: r.id, can_file_bug: false });

    const [row] = await owner`select tester_id, test_status, result from qa_results where id = ${r.id}`;
    expect(row).toEqual({ tester_id: w.qa.userId, test_status: "completed", result: "passed" });
  });

  it("lets owners, managers and QA record; others are refused; bodies are checked", async () => {
    const w = await world();
    const taskId = await task(w.o, w.projectId, "Card form");
    for (const who of [w.o, w.mgr, w.qa])
      await record(who, w.projectId, { task_id: taskId, result: "passed" });
    for (const who of [w.dev, w.viewer]) {
      const res = await call("POST", resultsUrl(w.projectId), who.cookie, {
        title: "x",
        task_id: taskId,
        result: "passed",
      });
      expect(res.statusCode).toBe(403);
    }
    const stranger = await call("POST", resultsUrl(w.projectId), w.stranger.cookie, {
      title: "x",
      task_id: taskId,
      result: "passed",
    });
    expect(stranger.statusCode).toBe(404);

    const bad = [
      { title: "No target", result: "passed" },
      { title: "No result", task_id: taskId },
      { title: "Planned with result", task_id: taskId, test_status: "planned", result: "passed" },
    ];
    for (const body of bad) {
      const res = await call("POST", resultsUrl(w.projectId), w.qa.cookie, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
    }
    const other = await world();
    const foreign = await task(other.o, other.projectId, "Elsewhere");
    const res = await call("POST", resultsUrl(w.projectId), w.qa.cookie, {
      title: "x",
      task_id: foreign,
      result: "passed",
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().issues).toEqual([{ field: "body.task_id", message: "Not in this project" }]);
  });

  it("completes a planned result once with If-Match; a completed result is final", async () => {
    const w = await world();
    const taskId = await task(w.o, w.projectId, "Card form", "in_review");
    const planned = await record(w.mgr, w.projectId, { task_id: taskId, test_status: "planned" });
    expect(planned).toMatchObject({ test_status: "planned", result: null, tested_at: null, can_edit: true });

    const stale = await call(
      "PATCH",
      resultUrl(planned.id),
      w.qa.cookie,
      { notes: "x" },
      { "if-match": "9" },
    );
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "version_conflict", current: { version: 1 } });
    const resultOnly = await call(
      "PATCH",
      resultUrl(planned.id),
      w.qa.cookie,
      { result: "failed" },
      { "if-match": "1" },
    );
    expect(resultOnly.json().issues?.[0]?.field).toBe("body.result");
    expect(resultOnly.statusCode).toBe(400);

    const done = await call(
      "PATCH",
      resultUrl(planned.id),
      w.qa.cookie,
      { test_status: "completed", result: "failed", notes: "Charged twice." },
      { "if-match": "1" },
    );
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toMatchObject({
      test_status: "completed",
      result: "failed",
      notes: "Charged twice.",
      tester: { id: w.qa.userId },
      version: 2,
      can_edit: false,
      can_file_bug: true,
    });
    expect(done.json().tested_at).not.toBeNull();

    const again = await call(
      "PATCH",
      resultUrl(planned.id),
      w.qa.cookie,
      { notes: "Changed my mind" },
      { "if-match": "2" },
    );
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("already_completed");
    const dev = await call("PATCH", resultUrl(planned.id), w.dev.cookie, { notes: "x" }, { "if-match": "2" });
    expect(dev.statusCode).toBe(403);
  });
});

describe("bugs from failed results (OQ-013, OQ-163)", () => {
  it("files one bug task from a failed result, linked to the result's requirements", async () => {
    const w = await world();
    const reqA = await requirement(w.o, w.projectId, "Pay by card");
    const reqB = await requirement(w.o, w.projectId, "Receipts");
    const taskId = await task(w.o, w.projectId, "Card form", "in_review");
    await link(w.o, reqB, taskId);
    const passed = await record(w.qa, w.projectId, { task_id: taskId, result: "passed" });
    const refused = await call("POST", resultUrl(passed.id, "/bug"), w.qa.cookie, {});
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe("not_failed");

    const failed = await record(w.qa, w.projectId, {
      title: "Pay twice",
      task_id: taskId,
      requirement_id: reqA,
      result: "failed",
      notes: "The card is charged twice.",
    });
    const dev = await call("POST", resultUrl(failed.id, "/bug"), w.dev.cookie, {});
    expect(dev.statusCode).toBe(403);

    const filed = await call("POST", resultUrl(failed.id, "/bug"), w.qa.cookie, {});
    expect(filed.statusCode, filed.body).toBe(201);
    const body = filed.json();
    expect(body).toMatchObject({
      id: failed.id,
      bug: { title: "Pay twice", status: "todo" },
      can_file_bug: false,
      version: 2,
    });

    const bug = await call("GET", `/api/tasks/${body.bug.id}`, w.dev.cookie);
    expect(bug.statusCode).toBe(200);
    expect(bug.json()).toMatchObject({ type: "bug", status: "todo", title: "Pay twice" });
    expect(bug.json().description).toContain("The card is charged twice.");
    const linked = await call("GET", `/api/tasks/${body.bug.id}/requirements`, w.dev.cookie);
    expect(
      linked
        .json()
        .items.map((i: { id: string }) => i.id)
        .sort(),
    ).toEqual([reqA, reqB].sort());

    // The bug shows the result it came from.
    const from = await call("GET", resultsUrl(w.projectId, `?bug_task_id=${body.bug.id}`), w.viewer.cookie);
    expect(from.json()).toMatchObject({ total: 1, items: [{ id: failed.id }] });

    const twice = await call("POST", resultUrl(failed.id, "/bug"), w.qa.cookie, { title: "Again" });
    expect(twice.statusCode).toBe(409);
    expect(twice.json().error).toBe("bug_filed");
  });
});

describe("tasks ready for testing (OQ-162) and regressions (OQ-165)", () => {
  it("queues in-review tasks and tasks with a merged pull request until their latest result passes", async () => {
    const w = await world();
    const reqId = await requirement(w.o, w.projectId, "Pay by card", "- A valid card is charged once");
    const inReview = await task(w.o, w.projectId, "In review", "in_review");
    const merged = await task(w.o, w.projectId, "Merged", "done");
    const openPr = await task(w.o, w.projectId, "Open PR", "in_progress");
    const cancelled = await task(w.o, w.projectId, "Cancelled", "cancelled");
    const tested = await task(w.o, w.projectId, "Tested", "in_review");
    await link(w.o, reqId, inReview);
    const prId = await pullRequest(w, merged, 41, "merged");
    await pullRequest(w, openPr, 42, "open");
    await pullRequest(w, cancelled, 43, "merged");
    await record(w.qa, w.projectId, { task_id: tested, result: "passed" });

    const queue = async () => {
      const res = await call("GET", queueUrl(w.projectId), w.viewer.cookie);
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    };
    const first = await queue();
    expect(first.total).toBe(2);
    expect(first.items.map((i: { task: { id: string } }) => i.task.id).sort()).toEqual(
      [inReview, merged].sort(),
    );
    const reviewItem = first.items.find((i: { task: { id: string } }) => i.task.id === inReview);
    expect(reviewItem).toMatchObject({
      requirements: [{ id: reqId, code: "REQ-1", acceptance_criteria: "- A valid card is charged once" }],
      pull_requests: [],
      latest_result: null,
      open_bugs: 0,
    });
    const mergedItem = first.items.find((i: { task: { id: string } }) => i.task.id === merged);
    expect(mergedItem.pull_requests).toEqual([
      { id: prId, number: 41, title: "PR 41", url: "https://github.com/acme/api/pull/41", status: "merged" },
    ]);

    // A failure after the pass puts the tested task back, marked as a regression, with its open bug.
    const failed = await record(w.qa, w.projectId, { task_id: tested, result: "failed" });
    expect(failed.regression).toBe(true);
    await call("POST", resultUrl(failed.id, "/bug"), w.qa.cookie, {});
    const second = await queue();
    const back = second.items.find((i: { task: { id: string } }) => i.task.id === tested);
    expect(back).toMatchObject({
      latest_result: { id: failed.id, result: "failed", regression: true },
      open_bugs: 1,
    });

    // Passing the in-review task takes it out.
    await record(w.qa, w.projectId, { task_id: inReview, requirement_id: reqId, result: "passed" });
    const third = await queue();
    expect(third.items.map((i: { task: { id: string } }) => i.task.id)).not.toContain(inReview);

    const regressions = await call("GET", resultsUrl(w.projectId, "?regression=true"), w.viewer.cookie);
    expect(regressions.json()).toMatchObject({ total: 1, items: [{ id: failed.id, regression: true }] });
    const failedOnly = await call("GET", resultsUrl(w.projectId, "?result=failed"), w.viewer.cookie);
    expect(failedOnly.json().total).toBe(1);
  });

  it("shows the acceptance criteria of the latest approved version, else of the draft", async () => {
    const w = await world();
    const reqId = await requirement(w.o, w.projectId, "Pay by card", "Charged once");
    const draftId = await requirement(w.o, w.projectId, "Receipts", "A receipt is mailed");
    const taskId = await task(w.o, w.projectId, "Card form", "in_review");
    await link(w.o, reqId, taskId);
    await link(w.o, draftId, taskId);
    const approved = await call("POST", `/api/requirements/${reqId}/versions/1/decision`, w.o.cookie, {
      decision: "approved",
    });
    expect(approved.statusCode, approved.body).toBe(200);
    // A newer draft after the approved version, as data from before change requests (T-081) may hold: the API
    // now changes an approved requirement only through a change request (OQ-176).
    await owner`insert into requirement_versions (organization_id, project_id, requirement_id, version, title,
        description, acceptance_criteria, status, approval_status)
      select organization_id, project_id, id, 2, title, description, 'Charged once, receipt shown', 'draft',
        'not_requested' from requirements where id = ${reqId}`;
    await owner`update requirements set version = 2, status = 'draft', approval_status = 'not_requested',
      acceptance_criteria = 'Charged once, receipt shown' where id = ${reqId}`;

    const res = await call("GET", queueUrl(w.projectId), w.qa.cookie);
    expect(res.json().items[0].requirements).toEqual([
      expect.objectContaining({
        id: reqId,
        acceptance_criteria: "Charged once",
        criteria_version: 1,
        criteria_approved: true,
      }),
      expect.objectContaining({
        id: draftId,
        acceptance_criteria: "A receipt is mailed",
        criteria_version: 1,
        criteria_approved: false,
      }),
    ]);
  });

  it("counts a regression on a requirement for results with no task", async () => {
    const w = await world();
    const reqId = await requirement(w.o, w.projectId, "Pay by card");
    await record(w.qa, w.projectId, { requirement_id: reqId, result: "passed" });
    const failed = await record(w.qa, w.projectId, { requirement_id: reqId, result: "failed" });
    expect(failed).toMatchObject({ regression: true, task: null });
    const firstFail = await record(w.qa, w.projectId, {
      requirement_id: await requirement(w.o, w.projectId, "Other"),
      result: "failed",
    });
    expect(firstFail.regression).toBe(false);
  });
});

describe("isolation", () => {
  it("answers 404 for a result of another organization", async () => {
    const w = await world();
    const taskId = await task(w.o, w.projectId, "Card form");
    const r = await record(w.qa, w.projectId, { task_id: taskId, result: "failed" });
    for (const [method, url, body] of [
      ["GET", resultUrl(r.id), undefined],
      ["PATCH", resultUrl(r.id), { notes: "x" }],
      ["POST", resultUrl(r.id, "/bug"), {}],
      ["GET", resultsUrl(w.projectId), undefined],
      ["GET", queueUrl(w.projectId), undefined],
    ] as const) {
      const res = await call(method, url, w.stranger.cookie, body);
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
  });
});
