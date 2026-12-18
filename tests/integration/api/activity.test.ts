// Activity timeline (T-036, FR-1.8, R-25, OQ-099, OQ-100) against real PostgreSQL: newest first, filters and keyset
// cursor on seeded events, linked platform entities, private documents hidden, sync results for managers only.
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

const activityUrl = (projectId: string, query = "") => `/api/projects/${projectId}/activity${query}`;
const SHA = "0".repeat(64);

interface Seed {
  type: string;
  entityType: string;
  externalId: string;
  sourceType: string;
  sourceName: string;
  at: string;
  integrationId?: string | null;
  repositoryId?: string | null;
  payload?: object;
}

async function seedEvent(orgId: string, projectId: string, e: Seed): Promise<string> {
  const [row] = await owner`insert into project_events
      (organization_id, project_id, repository_id, integration_id, event_type, schema_version, source_type,
       source_name, entity_type, entity_external_id, external_event_id, occurred_at, payload, payload_sha256)
    values (${orgId}, ${projectId}, ${e.repositoryId ?? null}, ${e.integrationId ?? null}, ${e.type}, 1,
       ${e.sourceType}, ${e.sourceName}, ${e.entityType}, ${e.externalId}, ${randomUUID()}, ${e.at},
       ${owner.json((e.payload ?? {}) as never)}, ${SHA})
    returning id`;
  return row?.id as string;
}

/** A project with a repository integration and five events (oldest first: task, private doc, note, agent, doc). */
async function seeded() {
  const w = await world();
  const { o, orgId, project } = w;
  const repo = await call("POST", `/api/projects/${project.id}/repositories`, o.cookie, {
    provider: "github",
    external_id: `acme-${randomUUID().slice(0, 8)}/app`,
  });
  const repositoryId = repo.json().id as string;
  const [integration] = await owner`insert into repository_integrations
      (organization_id, project_id, repository_id, adapter_type, adapter_version)
    values (${orgId}, ${project.id}, ${repositoryId}, 'markdown', '1') returning id`;
  const integrationId = integration?.id as string;
  const [task] =
    await owner`insert into tasks (organization_id, project_id, integration_id, external_id, title,
      source_type, source_reference)
    values (${orgId}, ${project.id}, ${integrationId}, 'TASK-1', 'Synced task', 'repository_adapter', 'TASKS.md#1')
    returning id`;
  const [secret] =
    await owner`insert into documents (organization_id, project_id, external_id, title, visibility,
      created_by)
    values (${orgId}, ${project.id}, 'DOC-PRIVATE', 'Private notes', 'private', ${o.userId}) returning id`;
  const [open] =
    await owner`insert into documents (organization_id, project_id, external_id, title, created_by)
    values (${orgId}, ${project.id}, 'DOC-OPEN', 'Overview', ${o.userId}) returning id`;

  const events = {
    task: await seedEvent(orgId, project.id, {
      type: "task.created",
      entityType: "task",
      externalId: "TASK-1",
      sourceType: "repository_adapter",
      sourceName: "markdown",
      at: "2027-01-01T10:00:00Z",
      integrationId,
      repositoryId,
      payload: { title: "Synced task" },
    }),
    secret: await seedEvent(orgId, project.id, {
      type: "document.updated",
      entityType: "document",
      externalId: "DOC-PRIVATE",
      sourceType: "platform",
      sourceName: "platform",
      at: "2027-01-02T10:00:00Z",
    }),
    note: await seedEvent(orgId, project.id, {
      type: "note.created",
      entityType: "note",
      externalId: "NOTE-1",
      sourceType: "manual",
      sourceName: "olive",
      at: "2027-01-03T10:00:00Z",
    }),
    agent: await seedEvent(orgId, project.id, {
      type: "progress.published",
      entityType: "task",
      externalId: "TASK-1",
      sourceType: "agent",
      sourceName: "claude-code",
      at: "2027-01-04T10:00:00Z",
      integrationId,
      repositoryId,
      payload: { summary: "Half done" },
    }),
    doc: await seedEvent(orgId, project.id, {
      type: "document.updated",
      entityType: "document",
      externalId: "DOC-OPEN",
      sourceType: "platform",
      sourceName: "platform",
      at: "2027-01-05T10:00:00Z",
    }),
  };
  await owner`insert into sync_results (organization_id, project_id, event_id, result)
    values (${orgId}, ${project.id}, ${events.task}, 'applied')`;
  return {
    ...w,
    repositoryId,
    integrationId,
    taskId: task?.id,
    secretId: secret?.id,
    openId: open?.id,
    events,
  };
}

const ids = (res: Res) => res.json().items.map((e: { id: string }) => e.id);

describe("GET /api/projects/:projectId/activity (FR-1.8)", () => {
  it("lists events newest first with entity, source, repository, actor and summary", async () => {
    const { dev, project, events, taskId, openId, repositoryId } = await seeded();
    const res = await call("GET", activityUrl(project.id), dev.cookie);
    expect(res.statusCode).toBe(200);
    expect(ids(res)).toEqual([events.doc, events.agent, events.note, events.task]);
    const [doc, agent, note, task] = res.json().items;
    expect(doc.entity).toEqual({ type: "document", id: openId, external_id: "DOC-OPEN", title: "Overview" });
    expect(agent).toMatchObject({
      event_type: "progress.published",
      entity: { type: "task", id: taskId, external_id: "TASK-1", title: "Synced task" },
      source: { type: "agent", name: "claude-code" },
      repository: { id: repositoryId, name: "app" },
      actor: { type: "agent", id: null, name: "claude-code" },
      summary: "Half done",
      sync_result: null,
    });
    expect(note).toMatchObject({ entity: { id: null, title: null }, actor: { type: "user", name: "olive" } });
    expect(task).toMatchObject({ actor: { type: "system" }, summary: "Synced task", sync_result: null });
    expect(res.json().next_cursor).toBeNull();
  });

  it("shows a private document's events to its author only, and sync results to managers (OQ-100)", async () => {
    const { o, mgr, project, events } = await seeded();
    const own = await call("GET", activityUrl(project.id), o.cookie);
    expect(ids(own)).toContain(events.secret);
    const managed = (await call("GET", activityUrl(project.id), mgr.cookie)).json().items;
    expect(managed.map((e: { id: string }) => e.id)).not.toContain(events.secret);
    expect(managed.find((e: { id: string }) => e.id === events.task).sync_result).toEqual({
      result: "applied",
      reason: null,
    });
  });

  it("filters by repository, entity type, source type and date range", async () => {
    const { dev, project, events, repositoryId } = await seeded();
    const q = async (query: string) =>
      ids(await call("GET", activityUrl(project.id, `?${query}`), dev.cookie));
    expect(await q(`repository_id=${repositoryId}`)).toEqual([events.agent, events.task]);
    expect(await q("entity_type=document&entity_type=note")).toEqual([events.doc, events.note]);
    expect(await q("source_type=agent")).toEqual([events.agent]);
    expect(await q("from=2027-01-03T10:00:00Z&to=2027-01-04T10:00:00Z")).toEqual([events.agent, events.note]);
    const bad = await call(
      "GET",
      activityUrl(project.id, "?from=2027-02-01T00:00:00Z&to=2027-01-01T00:00:00Z"),
      dev.cookie,
    );
    expect(bad.statusCode).toBe(400);
  });

  it("pages with a keyset cursor that new events do not shift", async () => {
    const { dev, orgId, project, events } = await seeded();
    const first = await call("GET", activityUrl(project.id, "?limit=2"), dev.cookie);
    expect(ids(first)).toEqual([events.doc, events.agent]);
    const cursor = first.json().next_cursor as string;
    expect(cursor).toEqual(expect.any(String));
    // A newer event arrives between pages.
    await seedEvent(orgId, project.id, {
      type: "note.created",
      entityType: "note",
      externalId: "NOTE-2",
      sourceType: "manual",
      sourceName: "olive",
      at: "2027-01-09T10:00:00Z",
    });
    const second = await call("GET", activityUrl(project.id, `?limit=2&cursor=${cursor}`), dev.cookie);
    expect(ids(second)).toEqual([events.note, events.task]);
    expect(second.json().next_cursor).toBeNull();
    const broken = await call("GET", activityUrl(project.id, "?cursor=nonsense"), dev.cookie);
    expect(broken.statusCode).toBe(400);
  });

  it("hides the timeline from anyone who may not read the project", async () => {
    const { m, stranger, project } = await seeded();
    for (const outsider of [m, stranger]) {
      expect((await call("GET", activityUrl(project.id), outsider.cookie)).statusCode).toBe(404);
    }
    expect((await call("GET", activityUrl(project.id))).statusCode).toBe(401);
  });
});
