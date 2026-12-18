// Repository registration (T-033, FR-1.6, FR-1.7, OQ-030, OQ-075–OQ-077) against real PostgreSQL: several
// repositories on one project, duplicates refused across the organization, permissions, audit, tenant isolation.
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

const reposUrl = (projectId: string, extra = "") => `/api/projects/${projectId}/repositories${extra}`;

async function createProject(by: Account, orgId: string, body: object = {}): Promise<Res> {
  return call("POST", "/api/projects", by.cookie, { organization_id: orgId, name: "Apollo", ...body });
}

async function addToProject(account: Account, orgId: string, projectId: string, role: string) {
  await owner`insert into project_members (organization_id, project_id, user_id, role)
    values (${orgId}, ${projectId}, ${account.userId}, ${role})`;
}

const register = (by: Account, projectId: string, body: object) =>
  call("POST", reposUrl(projectId), by.cookie, { provider: "github", ...body });

/** A unique GitHub `owner/name`, so tests never collide in the shared database. */
const repoId = (name: string) => `acme-${randomUUID().slice(0, 8)}/${name}`;

/**
 * An organization with an owner, an admin and a plain member; a `members` project with a manager, a developer
 * and a viewer; and someone from another organization.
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
  const project = (await createProject(o, orgId, { name: "Closed", visibility: "members" })).json();
  await addToProject(mgr, orgId, project.id, "manager");
  await addToProject(dev, orgId, project.id, "developer");
  await addToProject(viewer, orgId, project.id, "viewer");
  return { o, a, m, mgr, dev, viewer, stranger, orgId, project };
}

describe("POST /api/projects/:projectId/repositories (FR-1.6, FR-1.7)", () => {
  it("registers two repositories to one project and lists them", async () => {
    const { mgr, viewer, o, orgId, project } = await world();
    const org = `acme-${randomUUID().slice(0, 8)}`;
    const api = `${org}/api-repo`;
    const web = `${org}/web-app`;
    const first = await register(mgr, project.id, { external_id: api, url: `https://github.com/${api}.git` });
    expect(first.statusCode).toBe(201);
    expect(first.json()).toEqual({
      id: expect.any(String),
      project_id: project.id,
      provider: "github",
      external_id: api,
      name: "api-repo",
      url: `https://github.com/${api}`,
      default_branch: "main",
      integration_status: "pending",
      last_synced_at: null,
      created_at: expect.any(String),
    });
    const second = await register(mgr, project.id, { external_id: web, default_branch: "develop" });
    expect(second.statusCode).toBe(201);
    expect(second.json()).toMatchObject({ name: "web-app", default_branch: "develop" });

    const listed = await call("GET", reposUrl(project.id), viewer.cookie);
    expect(listed.statusCode).toBe(200);
    expect(listed.json().items.map((r: { external_id: string }) => r.external_id)).toEqual([api, web]);
    expect(listed.json().next_cursor).toBeNull();
    expect((await call("GET", `/api/projects/${project.id}`, o.cookie)).json().repository_count).toBe(2);

    const audit = await owner`select action, target_type, project_id, organization_id, actor_id, after
      from audit_log where target_id = ${first.json().id}`;
    expect(audit).toEqual([
      {
        action: "repository.registered",
        target_type: "repository",
        project_id: project.id,
        organization_id: orgId,
        actor_id: mgr.userId,
        after: {
          provider: "github",
          external_id: api,
          url: `https://github.com/${api}`,
          default_branch: "main",
        },
      },
    ]);
  });

  it("ignores integration status and last sync time sent by a client", async () => {
    const { o, project } = await world();
    const res = await register(o, project.id, {
      external_id: repoId("api"),
      integration_status: "active",
      last_synced_at: "2026-12-18T10:00:00Z",
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ integration_status: "pending", last_synced_at: null });
  });

  it("refuses the same repository twice in the organization, whatever the case (OQ-075)", async () => {
    const { o, orgId, project } = await world();
    const other = (await createProject(o, orgId, { name: "Other" })).json();
    const id = repoId("api");
    expect((await register(o, project.id, { external_id: id })).statusCode).toBe(201);

    for (const [projectId, externalId] of [
      [project.id, id],
      [project.id, id.toUpperCase()],
      [other.id, id],
    ] as const) {
      const dup = await register(o, projectId, { external_id: externalId });
      expect(dup.statusCode).toBe(409);
      expect(dup.json().error).toBe("already_registered");
    }
    const [row] = await owner`select count(*)::int as n from repositories where organization_id = ${orgId}`;
    expect(row?.n).toBe(1);
  });

  it("refuses concurrent registrations of one repository but one (OQ-075)", async () => {
    const { o, orgId, project } = await world();
    const other = (await createProject(o, orgId, { name: "Other" })).json();
    const id = repoId("api");
    const results = await Promise.all([
      register(o, project.id, { external_id: id }),
      register(o, other.id, { external_id: id }),
      register(o, project.id, { external_id: id }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
  });

  it("lets another organization register the same repository", async () => {
    const { o, project, stranger } = await world();
    const id = repoId("api");
    expect((await register(o, project.id, { external_id: id })).statusCode).toBe(201);
    const theirs = (await createProject(stranger, stranger.orgId)).json();
    expect((await register(stranger, theirs.id, { external_id: id })).statusCode).toBe(201);
  });

  it("validates fields (OQ-076)", async () => {
    const { o, project } = await world();
    const res = await call("POST", reposUrl(project.id), o.cookie, {
      provider: "gitlab",
      external_id: "not-a-full-name",
      default_branch: "bad..branch",
    });
    expect(res.statusCode).toBe(400);
    expect(
      res
        .json()
        .issues.map((i: { field: string }) => i.field)
        .sort(),
    ).toEqual(["body.default_branch", "body.external_id", "body.provider"]);
    const wrongUrl = await register(o, project.id, {
      external_id: repoId("api"),
      url: "https://github.com/someone/else",
    });
    expect(wrongUrl.statusCode).toBe(400);
    expect(wrongUrl.json().issues).toEqual([expect.objectContaining({ field: "body.url" })]);
  });
});

describe("permissions (FR-1.5, S-07)", () => {
  // Expected status per caller: list the `members` project's repositories, register one.
  const CASES: [string, number, number][] = [
    ["o", 200, 201],
    ["a", 200, 201],
    ["mgr", 200, 201],
    ["dev", 200, 403],
    ["viewer", 200, 403],
    ["m", 404, 404],
    ["stranger", 404, 404],
  ];

  it.each(CASES)("%s → list %i, register %i", async (who, list, add) => {
    const w = await world();
    const caller = w[who as keyof typeof w] as Account;
    expect((await call("GET", reposUrl(w.project.id), caller.cookie)).statusCode).toBe(list);
    expect((await register(caller, w.project.id, { external_id: repoId("api") })).statusCode).toBe(add);
  });

  it("answers 401 signed out and 404 for an unknown project", async () => {
    const { o, project } = await world();
    expect((await call("GET", reposUrl(project.id))).statusCode).toBe(401);
    expect((await call("GET", reposUrl(randomUUID()), o.cookie)).statusCode).toBe(404);
    expect((await register(o, randomUUID(), { external_id: repoId("api") })).statusCode).toBe(404);
  });
});

describe("GET /api/projects/:projectId/repositories", () => {
  it("pages by external id and shows only the project's own repositories", async () => {
    const { o, orgId, project } = await world();
    const other = (await createProject(o, orgId, { name: "Other" })).json();
    const ghOwner = `acme-${randomUUID().slice(0, 8)}`;
    for (const name of ["charlie", "Alpha", "bravo"]) {
      expect((await register(o, project.id, { external_id: `${ghOwner}/${name}` })).statusCode).toBe(201);
    }
    expect((await register(o, other.id, { external_id: repoId("elsewhere") })).statusCode).toBe(201);

    const page1 = (await call("GET", reposUrl(project.id, "?limit=2"), o.cookie)).json();
    expect(page1.items.map((r: { name: string }) => r.name)).toEqual(["Alpha", "bravo"]);
    const page2 = (
      await call("GET", reposUrl(project.id, `?limit=2&cursor=${page1.next_cursor}`), o.cookie)
    ).json();
    expect(page2.items.map((r: { name: string }) => r.name)).toEqual(["charlie"]);
    expect(page2.next_cursor).toBeNull();
  });
});
