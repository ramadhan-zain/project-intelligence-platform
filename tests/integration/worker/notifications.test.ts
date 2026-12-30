// Notifications (T-086, FR-12.1, FR-12.2; OQ-026, OQ-170 – OQ-172) against real PostgreSQL: each FR-12.1 event,
// made through the API (or as the sync stores it), becomes a notification for exactly its recipients when the
// notifications job runs: never the person who made the change, never someone who cannot read the project, never
// twice; muting a project or turning a kind off stops them; the API lists the caller's own, counts unread and
// marks them read.
import { randomBytes, randomUUID } from "node:crypto";
import { type AuthConfig, buildServer, CaptureMailer } from "@pip/api/server";
import { createDatabase, createSql } from "@pip/db";
import { runNotifications } from "@pip/worker/jobs/notifications";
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
const quiet = () => {};

let app: FastifyInstance;

beforeAll(async () => {
  await owner`delete from auth_rate_limits`;
  app = buildServer({ checks: {}, auth: { db, config, mailer: new CaptureMailer({ log: quiet }) } });
});

afterAll(async () => {
  await app.close();
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

type Res = Awaited<ReturnType<FastifyInstance["inject"]>>;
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
    cookie: res.cookies.find((c) => c.name === "pip_session")?.value as string,
  };
}

async function call(
  who: Account,
  method: "GET" | "POST" | "PATCH" | "PUT",
  url: string,
  payload?: object,
  version?: number,
): Promise<Res> {
  return app.inject({
    method,
    url,
    cookies: { pip_session: who.cookie },
    headers: version ? { "if-match": String(version) } : {},
    ...(payload ? { payload } : {}),
  });
}

async function ok(res: Promise<Res>) {
  const r = await res;
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json();
}

/** A `members` project with a manager, developer, designer, QA and viewer; an org member outside it; an outsider. */
async function world() {
  const o = await signUp("Olive Owner");
  const org = o.orgId;
  const [mgr, dev, designer, qa, viewer, member, outsider] = await Promise.all([
    signUp("Mia Manager"),
    signUp("Dev Developer"),
    signUp("Dee Designer"),
    signUp("Quinn QA"),
    signUp("Vic Viewer"),
    signUp("Max Member"),
    signUp("Oz Outsider"),
  ]);
  for (const who of [mgr, dev, designer, qa, viewer, member]) {
    await owner`insert into organization_members (organization_id, user_id, role, status)
      values (${org}, ${who.userId}, 'member', 'active')`;
  }
  const project = await ok(
    call(o, "POST", "/api/projects", { organization_id: org, name: "Checkout", visibility: "members" }),
  );
  for (const [who, role] of [
    [mgr, "manager"],
    [dev, "developer"],
    [designer, "designer"],
    [qa, "qa"],
    [viewer, "viewer"],
  ] as const) {
    await owner`insert into project_members (organization_id, project_id, user_id, role)
      values (${org}, ${project.id}, ${who.userId}, ${role})`;
  }
  return { o, mgr, dev, designer, qa, viewer, member, outsider, org, projectId: project.id as string };
}
type World = Awaited<ReturnType<typeof world>>;

/** One job pass for the organization, a moment past now so every committed row is inside the window. */
const pass = (w: World) =>
  runNotifications(db, {
    organizationIds: [w.org],
    now: new Date(Date.now() + 1_000),
    log: (e) => (e.msg === "notifications failed" ? console.error(e) : undefined),
  });

async function inbox(w: World, who: Account, query = "") {
  return ok(call(who, "GET", `/api/notifications?organization_id=${w.org}&limit=100${query}`));
}

const kinds = (page: { items: { kind: string; entity: { id: string } }[] }) =>
  page.items.map((n) => `${n.kind}:${n.entity.id}`).sort();

async function stored(w: World): Promise<Record<string, string[]>> {
  const rows = await owner`select user_id, kind, entity_id from notifications
      where organization_id = ${w.org} and not suppressed`;
  const out: Record<string, string[]> = {};
  for (const r of rows) {
    const user = r.user_id as string;
    out[user] = [...(out[user] ?? []), `${r.kind}:${r.entity_id}`];
  }
  for (const list of Object.values(out)) list.sort();
  return out;
}

describe("each FR-12.1 event reaches its recipients only (OQ-170)", () => {
  it("assignment, completion, blocking, merge, QA failure, requirement change, approval and milestone", async () => {
    const w = await world();
    const p = `/api/projects/${w.projectId}`;
    // A task the manager assigns to the developer: the developer hears of it.
    const task = await ok(call(w.mgr, "POST", `${p}/tasks`, { title: "Retry declined cards" }));
    const assigned = await ok(
      call(w.mgr, "PATCH", `/api/tasks/${task.id}`, { assignee_id: w.dev.userId }, 1),
    );
    // The manager blocks it: the developer hears; then the developer finishes it: the manager hears.
    const blocked = await ok(
      call(w.mgr, "PATCH", `/api/tasks/${task.id}`, { status: "blocked" }, assigned.version),
    );
    await ok(call(w.dev, "PATCH", `/api/tasks/${task.id}`, { status: "done" }, blocked.version));

    // A merged pull request linked to the task, as the sync stores it.
    const [repo] =
      await owner`insert into repositories (organization_id, project_id, provider, external_id, url,
        default_branch) values (${w.org}, ${w.projectId}, 'github', ${`acme/${randomUUID().slice(0, 8)}`},
        'https://github.com/acme/x', 'main') returning id`;
    const [pr] =
      await owner`insert into pull_requests (organization_id, project_id, repository_id, number, title,
        head_branch, base_branch, status, url, merged_at) values (${w.org}, ${w.projectId}, ${repo?.id}, 7, 'Retry once',
        'feature/retry', 'main', 'merged', 'https://github.com/acme/x/pull/7', now()) returning id`;
    await owner`insert into task_pull_requests (organization_id, project_id, task_id, pull_request_id, source)
      values (${w.org}, ${w.projectId}, ${task.id}, ${pr?.id}, 'branch')`;
    await owner`insert into pull_request_status_history (organization_id, project_id, pull_request_id, action,
        status, occurred_at) values (${w.org}, ${w.projectId}, ${pr?.id}, 'merged', 'merged', now()),
        (${w.org}, ${w.projectId}, ${pr?.id}, 'merged', 'merged', now())`;

    // The manager records a failed QA result on the task: the developer and the QA member hear.
    const qa = await ok(
      call(w.mgr, "POST", `${p}/qa-results`, { title: "Declined card", task_id: task.id, result: "failed" }),
    );
    // The owner edits a requirement linked to the task: every project member hears.
    const req = await ok(call(w.o, "POST", `${p}/requirements`, { title: "Retry a declined card" }));
    await ok(call(w.o, "PUT", `/api/requirements/${req.id}/tasks/${task.id}`));
    await ok(call(w.o, "PATCH", `/api/requirements/${req.id}`, { title: "Retry a declined card once" }, 1));
    // The designer asks for a design review: the managers hear (the designer is the one asking).
    const design = await ok(
      call(w.designer, "POST", `${p}/design-references`, { title: "Checkout", url: "https://figma.com/f/1" }),
    );
    await ok(call(w.designer, "POST", `/api/design-references/${design.id}/review`));
    const [approval] = await owner`select id from approvals where entity_id = ${design.id}`;
    // The owner moves a milestone: every project member hears.
    const milestone = await ok(call(w.o, "POST", `${p}/milestones`, { name: "Launch" }));
    await ok(call(w.o, "PATCH", `${p}/milestones/${milestone.id}`, { target_date: "2027-03-01" }, 1));

    const report = await pass(w);
    expect(report.failed).toEqual([]);

    const t = task.id as string;
    expect(await stored(w)).toEqual({
      [w.dev.userId]: [
        `milestone_changed:${milestone.id}`,
        `pull_request_merged:${pr?.id}`,
        `qa_failed:${qa.id}`,
        `requirement_changed:${req.id}`,
        `task_assigned:${t}`,
        `task_blocked:${t}`,
      ].sort(),
      // The manager wrote the task (its author), so hears it completed; a merge reaches assignees only.
      [w.mgr.userId]: [
        `approval_pending:${approval?.id}`,
        `milestone_changed:${milestone.id}`,
        `requirement_changed:${req.id}`,
        `task_completed:${t}`,
      ].sort(),
      [w.designer.userId]: [`milestone_changed:${milestone.id}`, `requirement_changed:${req.id}`].sort(),
      [w.qa.userId]: [
        `milestone_changed:${milestone.id}`,
        `qa_failed:${qa.id}`,
        `requirement_changed:${req.id}`,
      ].sort(),
      [w.viewer.userId]: [`milestone_changed:${milestone.id}`, `requirement_changed:${req.id}`].sort(),
    });
    // Nobody outside the project, and never the person who made the change (the owner, the member, the outsider
    // hold nothing; the designer asked for the review, so does not hear of it).

    // A second pass over an overlapping window adds nothing.
    const again = await pass(w);
    expect(again.made).toBe(0);
    expect(Object.values(await stored(w)).flat()).toHaveLength(17);

    // What the API answers the developer: newest first, with names and the unread count.
    const page = await inbox(w, w.dev);
    expect(page.total).toBe(6);
    expect(page.unread).toBe(6);
    const first = page.items.find((n: { kind: string }) => n.kind === "task_assigned");
    expect(first).toMatchObject({
      project: { id: w.projectId, name: "Checkout" },
      entity: { type: "task", id: t, title: "Retry declined cards" },
      actor: { id: w.mgr.userId, name: "Mia Manager" },
      read_at: null,
    });
    const requirement = page.items.find((n: { kind: string }) => n.kind === "requirement_changed");
    expect(requirement).toMatchObject({
      entity: { title: "REQ-1 Retry a declined card once" },
      detail: { version: 2, code: "REQ-1" },
    });
  });

  it("an initial import from a source and old merges are not news", async () => {
    const w = await world();
    const [integration] = await owner`insert into repositories (organization_id, project_id, provider,
        external_id, url, default_branch) values (${w.org}, ${w.projectId}, 'github',
        ${`acme/${randomUUID().slice(0, 8)}`}, 'https://github.com/acme/y', 'main') returning id`;
    const [ri] = await owner`insert into repository_integrations (organization_id, project_id, repository_id,
        adapter_type, adapter_version) values (${w.org}, ${w.projectId}, ${integration?.id}, 'markdown', '1')
        returning id`;
    const [task] = await owner`insert into tasks (organization_id, project_id, integration_id, source_type,
        external_id, title, status, assignee_id, source_reference) values (${w.org}, ${w.projectId}, ${ri?.id},
        'repository_adapter', 'T-1', 'Imported', 'done', ${w.dev.userId}, 'TASKS.md#T-1') returning id`;
    await owner`insert into task_versions (organization_id, project_id, task_id, version, status, changed_fields,
        snapshot, via) values (${w.org}, ${w.projectId}, ${task?.id}, 1, 'done', ${["title", "status", "assigneeId"]},
        ${owner.json({ title: "Imported", status: "done", assigneeId: w.dev.userId })}, 'source')`;
    const [pr] =
      await owner`insert into pull_requests (organization_id, project_id, repository_id, number, title,
        head_branch, base_branch, status, url, merged_at) values (${w.org}, ${w.projectId}, ${integration?.id}, 1, 'Old',
        'old', 'main', 'merged', 'https://github.com/acme/y/pull/1', now() - interval '30 days') returning id`;
    await owner`insert into pull_request_status_history (organization_id, project_id, pull_request_id, action,
        status, occurred_at) values (${w.org}, ${w.projectId}, ${pr?.id}, 'merged', 'merged',
        now() - interval '30 days')`;
    await pass(w);
    expect(await stored(w)).toEqual({});
  });

  it("leaves out a recipient who can no longer read the project, also from their list", async () => {
    const w = await world();
    const p = `/api/projects/${w.projectId}`;
    const milestone = await ok(call(w.o, "POST", `${p}/milestones`, { name: "Beta" }));
    await ok(call(w.o, "PATCH", `${p}/milestones/${milestone.id}`, { name: "Beta 2" }, 1));
    // The viewer leaves the project before the job runs: no notification.
    await owner`delete from project_members where project_id = ${w.projectId} and user_id = ${w.viewer.userId}`;
    await pass(w);
    expect(Object.keys(await stored(w)).sort()).toEqual(
      [w.dev.userId, w.designer.userId, w.mgr.userId, w.qa.userId].sort(),
    );
    // The designer leaves after it: their list no longer shows it.
    await owner`delete from project_members where project_id = ${w.projectId} and user_id = ${w.designer.userId}`;
    const page = await inbox(w, w.designer);
    expect(page).toMatchObject({ items: [], total: 0, unread: 0 });
  });
});

describe("settings (FR-12.2, OQ-171)", () => {
  it("muting a project stops its notifications; a kind turned off stops that kind", async () => {
    const w = await world();
    const p = `/api/projects/${w.projectId}`;
    const muted = await ok(
      call(w.dev, "PUT", "/api/notification-settings", {
        organization_id: w.org,
        project_id: w.projectId,
        muted: true,
      }),
    );
    expect(muted).toEqual({
      disabled_kinds: [],
      projects: [{ project_id: w.projectId, muted: true, disabled_kinds: [] }],
    });
    await ok(
      call(w.mgr, "PUT", "/api/notification-settings", {
        organization_id: w.org,
        disabled_kinds: ["milestone_changed"],
      }),
    );
    const task = await ok(call(w.o, "POST", `${p}/tasks`, { title: "Card form" }));
    await ok(call(w.o, "PATCH", `/api/tasks/${task.id}`, { assignee_id: w.dev.userId }, 1));
    const milestone = await ok(call(w.o, "POST", `${p}/milestones`, { name: "Beta" }));
    await ok(call(w.o, "PATCH", `${p}/milestones/${milestone.id}`, { name: "Beta 2" }, 1));
    await pass(w);
    const got = await stored(w);
    // The developer muted the project: nothing; the manager turned milestones off: nothing either.
    expect(got[w.dev.userId]).toBeUndefined();
    expect(got[w.mgr.userId]).toBeUndefined();
    expect(got[w.designer.userId]).toEqual([`milestone_changed:${milestone.id}`]);

    // Unmuting brings later ones back; a project row back to defaults is removed.
    const unmuted = await ok(
      call(w.dev, "PUT", "/api/notification-settings", {
        organization_id: w.org,
        project_id: w.projectId,
        muted: false,
      }),
    );
    expect(unmuted.projects).toEqual([]);
    await ok(call(w.o, "PATCH", `${p}/milestones/${milestone.id}`, { name: "Beta 3" }, 2));
    await pass(w);
    expect((await stored(w))[w.dev.userId]).toEqual([`milestone_changed:${milestone.id}`]);
  });

  it("refuses muting the organization, a project the caller does not read, and another organization", async () => {
    const w = await world();
    expect(
      (await call(w.dev, "PUT", "/api/notification-settings", { organization_id: w.org, muted: true }))
        .statusCode,
    ).toBe(400);
    const other = await ok(
      call(w.o, "POST", "/api/projects", { organization_id: w.org, name: "Closed", visibility: "members" }),
    );
    const closed = await call(w.member, "PUT", "/api/notification-settings", {
      organization_id: w.org,
      project_id: other.id,
      muted: true,
    });
    expect(closed.statusCode).toBe(404);
    for (const res of [
      await call(w.outsider, "GET", `/api/notifications?organization_id=${w.org}`),
      await call(w.outsider, "GET", `/api/notification-settings?organization_id=${w.org}`),
      await call(w.outsider, "POST", "/api/notifications/read", { organization_id: w.org }),
    ]) {
      expect(res.statusCode).toBe(404);
    }
  });
});

describe("reading (OQ-170)", () => {
  it("lists the caller's own, unread first by filter, and marks some or all read", async () => {
    const w = await world();
    const p = `/api/projects/${w.projectId}`;
    const a = await ok(call(w.o, "POST", `${p}/tasks`, { title: "A" }));
    const b = await ok(call(w.o, "POST", `${p}/tasks`, { title: "B" }));
    await ok(call(w.o, "PATCH", `/api/tasks/${a.id}`, { assignee_id: w.dev.userId }, 1));
    await ok(call(w.o, "PATCH", `/api/tasks/${b.id}`, { assignee_id: w.dev.userId }, 1));
    await pass(w);
    const page = await inbox(w, w.dev);
    expect(kinds(page)).toEqual([`task_assigned:${a.id}`, `task_assigned:${b.id}`].sort());
    // Another user's list does not hold them.
    expect((await inbox(w, w.mgr)).items).toEqual([]);

    const one = page.items[0].id;
    const marked = await ok(
      call(w.dev, "POST", "/api/notifications/read", { organization_id: w.org, ids: [one] }),
    );
    expect(marked).toEqual({ updated: 1, unread: 1 });
    // Marking someone else's does nothing.
    expect(
      await ok(
        call(w.mgr, "POST", "/api/notifications/read", { organization_id: w.org, ids: [page.items[1].id] }),
      ),
    ).toEqual({ updated: 0, unread: 0 });
    const unread = await inbox(w, w.dev, "&unread=true");
    expect(unread.items.map((n: { id: string }) => n.id)).toEqual([page.items[1].id]);
    expect(await ok(call(w.dev, "POST", "/api/notifications/read", { organization_id: w.org }))).toEqual({
      updated: 1,
      unread: 0,
    });
    const all = await inbox(w, w.dev);
    expect(all.items.every((n: { read_at: string | null }) => n.read_at !== null)).toBe(true);
  });
});
