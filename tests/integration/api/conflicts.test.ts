// Sync conflict review (T-121, BR-006, FR-9.9, OQ-111, OQ-124) against real PostgreSQL: managers list a project's
// open conflicts (resolved ones on request), paged newest first; resolving records who and when, is audited once and
// leaves the stored value as it was; others are refused.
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

async function seedConflict(
  orgId: string,
  projectId: string,
  field: string,
  at: string,
  values: { incoming: unknown; current: unknown } = { incoming: "done", current: "todo" },
): Promise<{ id: string; eventId: string }> {
  const eventId = await seedEvent(orgId, projectId, {
    type: "task.updated",
    entityType: "task",
    externalId: "TASK-1",
    sourceType: "manual",
    sourceName: "manual-edit",
    at,
  });
  const [row] = await owner`insert into sync_conflicts
      (organization_id, project_id, event_id, entity_type, entity_external_id, field, reason, owner, incoming,
       current, created_at)
    values (${orgId}, ${projectId}, ${eventId}, 'task', 'TASK-1', ${field}, 'not_owner', 'platform',
       ${JSON.stringify(values.incoming)}::text::jsonb, ${JSON.stringify(values.current)}::text::jsonb, ${at})
    returning id`;
  return { id: row?.id as string, eventId };
}

const conflictsUrl = (projectId: string, query = "") => `/api/projects/${projectId}/conflicts${query}`;
const resolveUrl = (projectId: string, id: string) => `/api/projects/${projectId}/conflicts/${id}/resolve`;

async function seeded() {
  const w = await world();
  const older = await seedConflict(w.orgId, w.project.id, "status", "2026-12-20T10:00:00Z");
  const middle = await seedConflict(w.orgId, w.project.id, "title", "2026-12-21T10:00:00Z", {
    incoming: "New title",
    current: "Old title",
  });
  const newest = await seedConflict(w.orgId, w.project.id, "assignee", "2026-12-22T10:00:00Z", {
    incoming: null,
    current: "dev-1",
  });
  return { ...w, older, middle, newest };
}

describe("GET /api/projects/:projectId/conflicts", () => {
  it("lists open conflicts newest first with their values, paged by cursor", async () => {
    const { mgr, project, older, middle, newest } = await seeded();
    const first = await call("GET", conflictsUrl(project.id, "?limit=2"), mgr.cookie);
    expect(first.statusCode).toBe(200);
    const page = first.json();
    expect(page.items.map((c: { id: string }) => c.id)).toEqual([newest.id, middle.id]);
    expect(page.items[0]).toEqual({
      id: newest.id,
      event_id: newest.eventId,
      entity: { type: "task", id: null, external_id: "TASK-1" },
      field: "assignee",
      reason: "not_owner",
      owner: "platform",
      incoming: null,
      current: "dev-1",
      created_at: "2026-12-22T10:00:00.000Z",
      resolved_at: null,
      resolved_by: null,
    });
    expect(page.items[1]).toMatchObject({ incoming: "New title", current: "Old title" });
    const second = await call(
      "GET",
      conflictsUrl(project.id, `?limit=2&cursor=${page.next_cursor}`),
      mgr.cookie,
    );
    expect(second.json()).toEqual({ items: [expect.objectContaining({ id: older.id })], next_cursor: null });
  });

  it("refuses members who may not manage the project, and hides it from outsiders", async () => {
    const { dev, viewer, m, stranger, project } = await seeded();
    for (const who of [dev, viewer]) {
      const res = await call("GET", conflictsUrl(project.id), who.cookie);
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe("forbidden");
    }
    for (const who of [m, stranger])
      expect((await call("GET", conflictsUrl(project.id), who.cookie)).statusCode).toBe(404);
    expect((await call("GET", conflictsUrl(project.id))).statusCode).toBe(401);
  });

  it("refuses a cursor it did not hand out", async () => {
    const { o, project } = await seeded();
    const res = await call("GET", conflictsUrl(project.id, "?cursor=nope"), o.cookie);
    expect(res.statusCode).toBe(400);
    expect(res.json().issues).toEqual([
      { field: "query.cursor", message: "Pass back next_cursor unchanged" },
    ]);
  });
});

describe("POST /api/projects/:projectId/conflicts/:conflictId/resolve", () => {
  it("sets resolved_at and resolved_by, audits once and leaves the stored value as it was", async () => {
    const { mgr, o, orgId, project, middle, newest, older } = await seeded();
    const res = await call("POST", resolveUrl(project.id, middle.id), mgr.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      id: middle.id,
      resolved_by: mgr.userId,
      incoming: "New title",
      current: "Old title",
    });
    expect(Date.parse(body.resolved_at)).not.toBeNaN();

    const again = await call("POST", resolveUrl(project.id, middle.id), o.cookie);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(body);

    const audit = await owner`select action, actor_id, target_type, target_id, project_id from audit_log
      where organization_id = ${orgId} and action = 'sync_conflict.resolved'`;
    expect(audit).toEqual([
      {
        action: "sync_conflict.resolved",
        actor_id: mgr.userId,
        target_type: "sync_conflict",
        target_id: middle.id,
        project_id: project.id,
      },
    ]);
    const [stored] =
      await owner`select incoming #>> '{}' as incoming, current #>> '{}' as current from sync_conflicts where id = ${middle.id}`;
    expect(stored).toEqual({ incoming: "New title", current: "Old title" });

    const open = await call("GET", conflictsUrl(project.id), mgr.cookie);
    expect(open.json().items.map((c: { id: string }) => c.id)).toEqual([newest.id, older.id]);
    const all = await call("GET", conflictsUrl(project.id, "?resolved=true"), mgr.cookie);
    expect(all.json().items.map((c: { id: string }) => c.id)).toEqual([newest.id, middle.id, older.id]);
  });

  it("refuses non-managers and answers 404 for a conflict of another project", async () => {
    const a = await seeded();
    const b = await seeded();
    const dev = await call("POST", resolveUrl(a.project.id, a.older.id), a.dev.cookie);
    expect(dev.statusCode).toBe(403);
    const other = await call("POST", resolveUrl(a.project.id, b.older.id), a.mgr.cookie);
    expect(other.statusCode).toBe(404);
    expect(other.json().error).toBe("not_found");
    const crossOrg = await call("POST", resolveUrl(b.project.id, b.older.id), a.mgr.cookie);
    expect(crossOrg.statusCode).toBe(404);
    const [row] = await owner`select resolved_at from sync_conflicts where id = ${b.older.id}`;
    expect(row?.resolved_at).toBeNull();
  });
});
