// Task API (T-034, FR-5.1 – FR-5.5, FR-8.3, OQ-035, OQ-091 – OQ-095) against real PostgreSQL: platform-native
// tasks with history, source-owned fields refused on a synchronized task, dependency cycles refused, comments,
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
  name: string;
  orgId: string;
  cookie: string;
}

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

async function join(account: Account, orgId: string, role: string): Promise<void> {
  await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${orgId}, ${account.userId}, ${role}, 'active')`;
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

/** Group key of platform-native tasks (R-11). */
const PLATFORM = "platform";

const tasksUrl = (projectId: string) => `/api/projects/${projectId}/tasks`;
const taskUrl = (taskId: string, extra = "") => `/api/tasks/${taskId}${extra}`;

async function addToProject(account: Account, orgId: string, projectId: string, role: string) {
  await owner`insert into project_members (organization_id, project_id, user_id, role)
    values (${orgId}, ${projectId}, ${account.userId}, ${role})`;
}

/** An organization with a `members` project: manager, developer, viewer; a plain member outside the project;
 * and a stranger from another organization. */
async function world() {
  const o = await signUp("Olive Owner", `Team ${randomUUID().slice(0, 8)}`);
  const orgId = o.orgId;
  const [m, mgr, dev, viewer, stranger] = await Promise.all([
    signUp("Max Member"),
    signUp("Mia Manager"),
    signUp("Dev Developer"),
    signUp("Vic Viewer"),
    signUp("Sam Stranger"),
  ]);
  for (const who of [m, mgr, dev, viewer]) await join(who, orgId, "member");
  const res = await call("POST", "/api/projects", o.cookie, {
    organization_id: orgId,
    name: "Apollo",
    visibility: "members",
  });
  expect(res.statusCode).toBe(201);
  const project = res.json();
  await addToProject(mgr, orgId, project.id, "manager");
  await addToProject(dev, orgId, project.id, "developer");
  await addToProject(viewer, orgId, project.id, "viewer");
  return { o, m, mgr, dev, viewer, stranger, orgId, project };
}

const create = async (by: Account, projectId: string, body: object = {}) =>
  call("POST", tasksUrl(projectId), by.cookie, { title: "Write the spec", ...body });

/** A task synchronized from a Markdown file of a registered repository (inserted as the source would). */
async function markdownTask(orgId: string, projectId: string, by: Account, configuration: object = {}) {
  const externalId = `acme-${randomUUID().slice(0, 8)}/app`;
  const repo = await call("POST", `/api/projects/${projectId}/repositories`, by.cookie, {
    provider: "github",
    external_id: externalId,
  });
  expect(repo.statusCode).toBe(201);
  const [integration] = await owner`insert into repository_integrations
      (organization_id, project_id, repository_id, adapter_type, adapter_version, configuration)
    values (${orgId}, ${projectId}, ${repo.json().id}, 'markdown', '1', ${owner.json(configuration)})
    returning id`;
  const [task] = await owner`insert into tasks
      (organization_id, project_id, integration_id, external_id, title, status, original_status,
       source_type, source_path, source_reference)
    values (${orgId}, ${projectId}, ${integration?.id}, 'TASK-1', 'Synced task', 'todo', 'Todo',
       'repository_adapter', 'docs/TASKS.md', 'docs/TASKS.md#task-1')
    returning id`;
  return task?.id as string;
}

describe("platform-native tasks (FR-5.2, FR-5.5)", () => {
  it("creates a task, changes it with If-Match and keeps every version", async () => {
    const { dev, mgr, project } = await world();
    const created = await create(dev, project.id, {
      priority: "high",
      labels: ["api"],
      assignee_id: mgr.userId,
      start_date: "2027-01-04",
      due_date: "2027-01-08",
    });
    expect(created.statusCode).toBe(201);
    const task = created.json();
    expect(task).toMatchObject({
      project_id: project.id,
      title: "Write the spec",
      type: "task",
      status: "backlog",
      priority: "high",
      labels: ["api"],
      assignee: { id: mgr.userId, name: "Mia Manager", image: null },
      start_date: "2027-01-04",
      due_date: "2027-01-08",
      source: { type: "platform", integration_id: null, repository: null },
      is_blocked: false,
      dependencies: { blocking: [], blocked_by: [] },
      lock_reason: {},
      version: 1,
    });
    expect(task.editable_fields).toEqual([
      "title",
      "description",
      "type",
      "status",
      "priority",
      "labels",
      "assignee_id",
      "milestone_id",
      "start_date",
      "due_date",
    ]);

    const noIfMatch = await call("PATCH", taskUrl(task.id), dev.cookie, { status: "in_progress" });
    expect(noIfMatch.statusCode).toBe(400);
    expect(noIfMatch.json().issues[0].field).toBe("headers.if-match");

    const moved = await call(
      "PATCH",
      taskUrl(task.id),
      dev.cookie,
      { status: "in_progress" },
      { "if-match": "1" },
    );
    expect(moved.statusCode).toBe(200);
    expect(moved.json()).toMatchObject({ status: "in_progress", version: 2 });

    const stale = await call("PATCH", taskUrl(task.id), mgr.cookie, { title: "Old" }, { "if-match": "1" });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({
      error: "version_conflict",
      current: { version: 2, title: "Write the spec" },
    });

    const history = await call("GET", taskUrl(task.id, "/history"), dev.cookie);
    expect(history.statusCode).toBe(200);
    const versions = history.json().items;
    expect(versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect(versions[0]).toMatchObject({
      status: "in_progress",
      changed_fields: ["status"],
      changes: [{ field: "status", before: "backlog", after: "in_progress" }],
      actor: { type: "user", id: dev.userId, name: "Dev Developer" },
    });
    expect(versions[1].changes).toContainEqual({ field: "title", before: null, after: "Write the spec" });
    expect(history.json().total).toBe(2);
  });

  it("refuses a start date after the due date (OQ-035)", async () => {
    const { dev, project } = await world();
    const bad = await create(dev, project.id, { start_date: "2027-02-10", due_date: "2027-02-01" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().issues).toEqual([{ field: "body.due_date", message: "due_date is before start_date" }]);

    const task = (await create(dev, project.id, { due_date: "2027-02-01" })).json();
    const late = await call(
      "PATCH",
      taskUrl(task.id),
      dev.cookie,
      { start_date: "2027-02-05" },
      { "if-match": "1" },
    );
    expect(late.statusCode).toBe(400);
    expect(late.json().issues[0].field).toBe("body.due_date");
    const ok = await call(
      "PATCH",
      taskUrl(task.id),
      dev.cookie,
      { start_date: "2027-01-25" },
      { "if-match": "1" },
    );
    expect(ok.statusCode).toBe(200);
    expect(ok.json().start_date).toBe("2027-01-25");
  });

  it("lists the project's tasks with filters and the total", async () => {
    const { dev, viewer, project } = await world();
    await create(dev, project.id, { title: "Alpha", status: "todo" });
    await create(dev, project.id, { title: "Beta", status: "blocked" });
    await create(dev, project.id, { title: "Gamma", status: "todo", priority: "urgent" });
    const todo = await call("GET", `${tasksUrl(project.id)}?status=todo&sort=title`, viewer.cookie);
    expect(todo.statusCode).toBe(200);
    expect(todo.json().items.map((t: { title: string }) => t.title)).toEqual(["Alpha", "Gamma"]);
    expect(todo.json().total).toBe(2);
    expect(todo.json().items[0].editable_fields).toEqual([]);
    const blocked = await call("GET", `${tasksUrl(project.id)}?blocked=true`, viewer.cookie);
    expect(blocked.json().items.map((t: { title: string }) => t.title)).toEqual(["Beta"]);
  });
});

describe("filters and counts (R-10, R-11)", () => {
  it("filters by assignee me / none and by source, and counts per group", async () => {
    const { o, dev, mgr, orgId, project } = await world();
    await create(dev, project.id, { title: "Mine", assignee_id: dev.userId, status: "todo" });
    await create(dev, project.id, { title: "Theirs", assignee_id: mgr.userId, status: "todo" });
    await create(dev, project.id, { title: "Nobody's", status: "done" });
    await markdownTask(orgId, project.id, o);

    const titles = async (query: string) =>
      (await call("GET", `${tasksUrl(project.id)}?${query}&sort=title`, dev.cookie))
        .json()
        .items.map((t: { title: string }) => t.title);
    expect(await titles("assignee=me")).toEqual(["Mine"]);
    expect(await titles("assignee=none&source=platform")).toEqual(["Nobody's"]);
    expect(await titles(`assignee=${mgr.userId}&assignee=none&source=platform`)).toEqual([
      "Nobody's",
      "Theirs",
    ]);
    expect(await titles("source=platform&status=todo")).toEqual(["Mine", "Theirs"]);
    const repoId = (await call("GET", `/api/projects/${project.id}/repositories`, dev.cookie)).json().items[0]
      .id;
    expect(await titles(`source=${repoId}`)).toEqual(["Synced task"]);

    const counts = (group: string) =>
      call("GET", `${tasksUrl(project.id)}/counts?group_by=${group}`, dev.cookie).then((r) => r.json().items);
    expect(await counts("status")).toEqual([
      { key: "todo", label: "todo", count: 3 },
      { key: "done", label: "done", count: 1 },
    ]);
    expect(await counts("assignee")).toEqual([
      { key: "none", label: "Unassigned", count: 2 },
      { key: dev.userId, label: "Dev Developer", count: 1 },
      { key: mgr.userId, label: "Mia Manager", count: 1 },
    ]);
    expect(await counts("repository")).toEqual([
      { key: PLATFORM, label: "Platform", count: 3 },
      { key: repoId, label: "app", count: 1 },
    ]);
    const filtered = await call(
      "GET",
      `${tasksUrl(project.id)}/counts?group_by=status&assignee=me`,
      dev.cookie,
    );
    expect(filtered.json().items).toEqual([{ key: "todo", label: "todo", count: 1 }]);
  });

  it("filters to agent changes not yet accepted with agent=true (BR-012, T-123)", async () => {
    const { dev, project } = await world();
    const ids: Record<string, string> = {};
    for (const title of ["Person's", "Agent's", "Accepted"]) {
      ids[title] = (await create(dev, project.id, { title })).json().id;
    }
    await owner`update tasks set agent_changed_at = now() where id in ${owner([ids["Agent's"], ids.Accepted] as string[])}`;
    await owner`update tasks set accepted_at = now(), accepted_by = ${dev.userId} where id = ${ids.Accepted as string}`;

    const agentOnly = await call("GET", `${tasksUrl(project.id)}?agent=true`, dev.cookie);
    expect(agentOnly.statusCode).toBe(200);
    expect(agentOnly.json().items.map((t: { title: string }) => t.title)).toEqual(["Agent's"]);
    expect(agentOnly.json().total).toBe(1);
    expect((await call("GET", `${tasksUrl(project.id)}?agent=false`, dev.cookie)).json().total).toBe(3);
    const counts = await call("GET", `${tasksUrl(project.id)}/counts?group_by=status&agent=true`, dev.cookie);
    expect(counts.json().items).toEqual([{ key: "backlog", label: "backlog", count: 1 }]);
  });
});

describe("source ownership (FR-5.1, FR-8.3)", () => {
  it("refuses a status change on a Markdown-sourced task with 422 source_owned", async () => {
    const { o, dev, orgId, project } = await world();
    const taskId = await markdownTask(orgId, project.id, o);

    const read = await call("GET", taskUrl(taskId), dev.cookie);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({
      external_id: "TASK-1",
      status: "todo",
      original_status: "Todo",
      source: { type: "markdown", path: "docs/TASKS.md", reference: "docs/TASKS.md#task-1" },
      editable_fields: ["milestone_id", "start_date", "due_date"],
    });
    expect(read.json().field_ownership).toMatchObject({
      status: "source",
      title: "source",
      due_date: "platform",
    });
    expect(read.json().lock_reason).toMatchObject({ status: "Owned by markdown · edit in docs/TASKS.md" });
    expect(read.json().lock_reason.due_date).toBeUndefined();

    const refused = await call("PATCH", taskUrl(taskId), dev.cookie, { status: "done" }, { "if-match": "1" });
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({
      error: "source_owned",
      issues: [{ field: "body.status", owner: "markdown", source_path: "docs/TASKS.md" }],
    });
    const [row] = await owner`select status, version from tasks where id = ${taskId}`;
    expect(row).toEqual({ status: "todo", version: 1 });

    // The same value is no change; a platform-owned field on a synchronized task is editable (OQ-094).
    const planned = await call(
      "PATCH",
      taskUrl(taskId),
      dev.cookie,
      { status: "todo", due_date: "2027-03-01" },
      { "if-match": "1" },
    );
    expect(planned.statusCode).toBe(200);
    expect(planned.json()).toMatchObject({ status: "todo", due_date: "2027-03-01", version: 2 });
  });

  it("follows the integration's authority overrides (OQ-090)", async () => {
    const { o, dev, orgId, project } = await world();
    const taskId = await markdownTask(orgId, project.id, o, {
      authority: { task: { fields: { status: "platform" } } },
    });
    const read = await call("GET", taskUrl(taskId), dev.cookie);
    expect(read.json().editable_fields).toEqual(["status", "milestone_id", "start_date", "due_date"]);
    const moved = await call("PATCH", taskUrl(taskId), dev.cookie, { status: "done" }, { "if-match": "1" });
    expect(moved.statusCode).toBe(200);
    const titled = await call(
      "PATCH",
      taskUrl(taskId),
      dev.cookie,
      { title: "Renamed" },
      { "if-match": "2" },
    );
    expect(titled.statusCode).toBe(422);
    expect(titled.json().issues[0].field).toBe("body.title");
  });
});

describe("dependencies (FR-5.4)", () => {
  it("adds and removes dependencies and refuses cycles, duplicates and other projects", async () => {
    const { dev, o, orgId, project } = await world();
    const [a, b, c] = await Promise.all(
      ["A", "B", "C"].map(async (title) => (await create(dev, project.id, { title })).json()),
    );
    const depend = (blocked: string, blocking: string) =>
      call("POST", taskUrl(blocked, "/dependencies"), dev.cookie, { blocking_task_id: blocking });

    const ab = await depend(a.id, b.id);
    expect(ab.statusCode).toBe(200);
    expect(ab.json()).toMatchObject({
      is_blocked: true,
      blocked_by_count: 1,
      dependencies: { blocked_by: [{ id: b.id, title: "B" }] },
    });
    expect((await depend(b.id, c.id)).statusCode).toBe(200);

    const twice = await depend(a.id, b.id);
    expect(twice.statusCode).toBe(409);
    expect(twice.json().error).toBe("dependency_exists");

    // C blocks B blocks A: A blocking C would close A → C → B → A.
    const cycle = await depend(c.id, a.id);
    expect(cycle.statusCode).toBe(409);
    expect(cycle.json().error).toBe("dependency_cycle");
    expect(cycle.json().message).toContain(`${a.id} → ${c.id} → ${b.id} → ${a.id}`);
    expect((await depend(a.id, a.id)).json().error).toBe("dependency_cycle");

    const other = (
      await call("POST", "/api/projects", o.cookie, { organization_id: orgId, name: "Other" })
    ).json();
    const elsewhere = (await create(o, other.id, { title: "Elsewhere" })).json();
    expect((await depend(a.id, elsewhere.id)).statusCode).toBe(404);

    const blocks = await call("GET", taskUrl(b.id), dev.cookie);
    expect(blocks.json().dependencies.blocking).toEqual([
      { id: a.id, title: "A", status: "backlog", external_id: null },
    ]);

    const removed = await call("DELETE", taskUrl(a.id, `/dependencies/${b.id}`), dev.cookie);
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toMatchObject({ is_blocked: false, dependencies: { blocked_by: [] } });
    expect((await call("DELETE", taskUrl(a.id, `/dependencies/${b.id}`), dev.cookie)).statusCode).toBe(404);
  });
});

describe("comments (FR-5.3)", () => {
  it("lets writers comment, lists comments oldest first", async () => {
    const { dev, mgr, viewer, project } = await world();
    const task = (await create(dev, project.id)).json();
    const first = await call("POST", taskUrl(task.id, "/comments"), dev.cookie, { body: "First" });
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ body: "First", author: { id: dev.userId, name: "Dev Developer" } });
    await call("POST", taskUrl(task.id, "/comments"), mgr.cookie, { body: "Second" });
    const refused = await call("POST", taskUrl(task.id, "/comments"), viewer.cookie, { body: "Nope" });
    expect(refused.statusCode).toBe(403);

    const listed = await call("GET", taskUrl(task.id, "/comments"), viewer.cookie);
    expect(listed.json().items.map((c: { body: string }) => c.body)).toEqual(["First", "Second"]);
    expect((await call("GET", taskUrl(task.id), viewer.cookie)).json().comment_count).toBe(2);
  });
});

describe("permissions and isolation", () => {
  it("lets viewers read only, hides tasks from outsiders and checks the assignee (OQ-093)", async () => {
    const { dev, viewer, m, stranger, project } = await world();
    const task = (await create(dev, project.id)).json();

    expect((await create(viewer, project.id)).statusCode).toBe(403);
    const patch = await call("PATCH", taskUrl(task.id), viewer.cookie, { title: "X" }, { "if-match": "1" });
    expect(patch.statusCode).toBe(403);
    expect((await call("GET", taskUrl(task.id), viewer.cookie)).json().editable_fields).toEqual([]);

    // Not a project member of a `members` project, and someone from another organization: same 404.
    for (const outsider of [m, stranger]) {
      const res = await call("GET", taskUrl(task.id), outsider.cookie);
      expect(res.statusCode).toBe(404);
      expect(res.json().message).toBe("Task not found");
    }
    expect((await call("GET", taskUrl(randomUUID()), dev.cookie)).statusCode).toBe(404);
    expect((await call("GET", tasksUrl(project.id), stranger.cookie)).statusCode).toBe(404);

    const unreadable = await create(dev, project.id, { assignee_id: m.userId });
    expect(unreadable.statusCode).toBe(400);
    expect(unreadable.json().issues[0].field).toBe("body.assignee_id");
    const foreign = await create(dev, project.id, { assignee_id: stranger.userId });
    expect(foreign.statusCode).toBe(400);
    const milestone = await create(dev, project.id, { milestone_id: randomUUID() });
    expect(milestone.statusCode).toBe(400);
    expect(milestone.json().issues[0].field).toBe("body.milestone_id");
  });
});
