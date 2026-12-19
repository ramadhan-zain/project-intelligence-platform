// Document API (T-035, FR-11.1, FR-11.2, FR-11.4, FR-11.5; R-22 – R-24) against real PostgreSQL: native Markdown
// documents with versions, diff and restore as a new version, source-owned documents refused, visibility on
// every read, delete, permissions and tenant isolation.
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

const docsUrl = (projectId: string, query = "") => `/api/projects/${projectId}/documents${query}`;
const docUrl = (id: string, extra = "") => `/api/documents/${id}${extra}`;

/** Owner; manager, developer, viewer of a `members` project; a member outside it; a stranger. */
async function world() {
  const o = await signUp("Olive Owner");
  const orgId = o.orgId;
  const [m, mgr, dev, dev2, viewer, stranger] = await Promise.all([
    signUp("Max Member"),
    signUp("Mia Manager"),
    signUp("Dev Developer"),
    signUp("Dot Developer"),
    signUp("Vic Viewer"),
    signUp("Sam Stranger"),
  ]);
  for (const who of [m, mgr, dev, dev2, viewer]) {
    await owner`insert into organization_members (organization_id, user_id, role, status)
      values (${orgId}, ${who.userId}, 'member', 'active')`;
  }
  const res = await call("POST", "/api/projects", o.cookie, {
    organization_id: orgId,
    name: "Apollo",
    visibility: "members",
  });
  expect(res.statusCode).toBe(201);
  const project = res.json();
  for (const [who, role] of [
    [mgr, "manager"],
    [dev, "developer"],
    [dev2, "developer"],
    [viewer, "viewer"],
  ] as const) {
    await owner`insert into project_members (organization_id, project_id, user_id, role)
      values (${orgId}, ${project.id}, ${who.userId}, ${role})`;
  }
  return { o, m, mgr, dev, dev2, viewer, stranger, orgId, projectId: project.id as string };
}

async function create(by: Account, projectId: string, body: object = {}) {
  const res = await call("POST", docsUrl(projectId), by.cookie, { title: "Architecture", ...body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

async function patch(by: Account, id: string, version: number, body: object) {
  return call("PATCH", docUrl(id), by.cookie, body, { "if-match": String(version) });
}

/** A document synchronized from a repository file (inserted as the source would). */
async function repositoryDocument(orgId: string, projectId: string) {
  const repositoryId = randomUUID();
  const integrationId = randomUUID();
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
    values (${repositoryId}, ${orgId}, ${projectId}, 'github', ${`acme/docs-${repositoryId.slice(0, 6)}`},
            'https://github.com/acme/docs', 'main')`;
  await owner`insert into repository_integrations (id, organization_id, project_id, repository_id, adapter_type, adapter_version)
    values (${integrationId}, ${orgId}, ${projectId}, ${repositoryId}, 'markdown', '1.0.0')`;
  const [doc] = await owner`insert into documents (organization_id, project_id, repository_id, integration_id,
      external_id, title, type, content, origin, visibility, source_path, source_reference)
    values (${orgId}, ${projectId}, ${repositoryId}, ${integrationId}, 'docs/adr.md', 'ADR 1', 'technical_decision',
            '# ADR', 'repository', 'project', 'docs/adr.md', 'main@abc123')
    returning id`;
  await owner`insert into document_versions (organization_id, project_id, document_id, version, title, content,
      changed_fields, snapshot)
    values (${orgId}, ${projectId}, ${doc?.id}, 1, 'ADR 1', '# ADR', '{title,content}', '{}')`;
  return { id: doc?.id as string, repositoryId };
}

describe("native documents", () => {
  it("creates, edits with If-Match, versions every change and serves history", async () => {
    const w = await world();
    const created = await create(w.dev, w.projectId, {
      content: "# Overview\nline two",
      type: "architecture",
    });
    expect(created).toMatchObject({
      title: "Architecture",
      type: "architecture",
      format: "markdown",
      origin: "platform",
      visibility: "project",
      version: 1,
      content: "# Overview\nline two",
      created_by: { id: w.dev.userId, name: "Dev Developer" },
      updated_by: { id: w.dev.userId },
      editable_fields: ["title", "type", "content", "visibility"],
      can_restore: true,
      repository: null,
      links: [],
    });

    const edited = await patch(w.dev2, created.id, 1, { content: "# Overview\nline 2\nline three" });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json()).toMatchObject({
      version: 2,
      updated_by: { id: w.dev2.userId },
      can_restore: false,
    });

    // A stale version is a conflict with the current record.
    const stale = await patch(w.dev, created.id, 1, { title: "Stale" });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "version_conflict", current: { version: 2 } });
    expect((await patch(w.dev, created.id, 2, {})).statusCode).toBe(400);
    expect((await call("PATCH", docUrl(created.id), w.dev.cookie, { title: "x" })).statusCode).toBe(400);

    const versions = await call("GET", docUrl(created.id, "/versions"), w.viewer.cookie);
    expect(versions.statusCode).toBe(200);
    expect(versions.json()).toMatchObject({
      total: 2,
      next_cursor: null,
      items: [
        {
          version: 2,
          changed_fields: ["content"],
          actor: { type: "user", id: w.dev2.userId, name: "Dot Developer" },
        },
        { version: 1, actor: { type: "user", id: w.dev.userId } },
      ],
    });
    const v1 = await call("GET", docUrl(created.id, "/versions/1"), w.viewer.cookie);
    expect(v1.json()).toMatchObject({ version: 1, content: "# Overview\nline two" });
    expect((await call("GET", docUrl(created.id, "/versions/9"), w.viewer.cookie)).statusCode).toBe(404);
  });

  it("compares two versions line by line", async () => {
    const w = await world();
    const doc = await create(w.dev, w.projectId, { content: "a\nb\nc" });
    await patch(w.dev, doc.id, 1, { content: "a\nB\nc\nd" });
    const res = await call("GET", docUrl(doc.id, "/diff?from=1&to=2"), w.viewer.cookie);
    expect(res.statusCode).toBe(200);
    const diff = res.json();
    expect(diff.from).toMatchObject({ version: 1, content: "a\nb\nc" });
    expect(diff.to).toMatchObject({ version: 2, content: "a\nB\nc\nd" });
    expect(diff.lines).toEqual([
      { op: "equal", text: "a" },
      { op: "delete", text: "b" },
      { op: "insert", text: "B" },
      { op: "equal", text: "c" },
      { op: "insert", text: "d" },
    ]);
    expect((await call("GET", docUrl(doc.id, "/diff?from=1&to=7"), w.viewer.cookie)).statusCode).toBe(404);
    expect((await call("GET", docUrl(doc.id, "/diff?from=1"), w.viewer.cookie)).statusCode).toBe(400);
  });

  it("restores a version as a new version; history is never rewritten", async () => {
    const w = await world();
    const doc = await create(w.dev, w.projectId, { title: "Plan", content: "first" });
    await patch(w.dev, doc.id, 1, { title: "Plan v2", content: "second" });

    const restored = await call("POST", docUrl(doc.id, "/versions/1/restore"), w.dev.cookie);
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json()).toMatchObject({ version: 3, title: "Plan", content: "first" });

    const versions = (await call("GET", docUrl(doc.id, "/versions"), w.dev.cookie)).json();
    expect(versions.items.map((v: { version: number; title: string }) => [v.version, v.title])).toEqual([
      [3, "Plan"],
      [2, "Plan v2"],
      [1, "Plan"],
    ]);
    expect((await call("GET", docUrl(doc.id, "/versions/2"), w.dev.cookie)).json()).toMatchObject({
      content: "second",
    });
    expect((await call("POST", docUrl(doc.id, "/versions/8/restore"), w.dev.cookie)).statusCode).toBe(404);
  });

  it("lets the creator or a manager restore and delete, not another writer", async () => {
    const w = await world();
    const doc = await create(w.dev, w.projectId, { content: "one" });
    await patch(w.dev, doc.id, 1, { content: "two" });

    for (const who of [w.dev2, w.viewer]) {
      expect((await call("POST", docUrl(doc.id, "/versions/1/restore"), who.cookie)).statusCode).toBe(403);
      expect((await call("DELETE", docUrl(doc.id), who.cookie)).statusCode).toBe(403);
    }
    expect((await call("POST", docUrl(doc.id, "/versions/1/restore"), w.mgr.cookie)).statusCode).toBe(200);

    const deleted = await call("DELETE", docUrl(doc.id), w.mgr.cookie);
    expect(deleted.statusCode).toBe(204);
    expect((await call("GET", docUrl(doc.id), w.dev.cookie)).statusCode).toBe(404);
    expect((await call("GET", docUrl(doc.id, "/versions"), w.dev.cookie)).statusCode).toBe(404);
    const list = (await call("GET", docsUrl(w.projectId), w.dev.cookie)).json();
    expect(list.items.map((d: { id: string }) => d.id)).not.toContain(doc.id);
    // History is kept.
    const [{ n }] =
      (await owner`select count(*)::int as n from document_versions where document_id = ${doc.id}`) as [
        { n: number },
      ];
    expect(n).toBe(3);
  });
});

describe("source-owned documents", () => {
  it("refuses edit, restore and delete of a repository document with source_owned", async () => {
    const w = await world();
    const synced = await repositoryDocument(w.orgId, w.projectId);
    const got = await call("GET", docUrl(synced.id), w.mgr.cookie);
    expect(got.statusCode).toBe(200);
    expect(got.json()).toMatchObject({
      origin: "repository",
      editable_fields: [],
      can_restore: false,
      source_path: "docs/adr.md",
      source_reference: "main@abc123",
      repository: { id: synced.repositoryId },
    });

    for (const res of [
      await patch(w.o, synced.id, 1, { content: "changed" }),
      await call("POST", docUrl(synced.id, "/versions/1/restore"), w.o.cookie),
      await call("DELETE", docUrl(synced.id), w.o.cookie),
    ]) {
      expect(res.statusCode).toBe(422);
      expect(res.json().error).toBe("source_owned");
    }
  });
});

describe("visibility", () => {
  it("shows a private document to its creator only, and hides it as not found", async () => {
    const w = await world();
    const secret = await create(w.dev, w.projectId, { title: "Notes", visibility: "private" });
    const open = await create(w.dev, w.projectId, { title: "Public", visibility: "project" });

    expect((await call("GET", docUrl(secret.id), w.dev.cookie)).statusCode).toBe(200);
    for (const who of [w.o, w.mgr, w.dev2]) {
      expect((await call("GET", docUrl(secret.id), who.cookie)).statusCode).toBe(404);
      expect((await call("GET", docUrl(secret.id, "/versions"), who.cookie)).statusCode).toBe(404);
      const ids = (await call("GET", docsUrl(w.projectId), who.cookie))
        .json()
        .items.map((d: { id: string }) => d.id);
      expect(ids).toContain(open.id);
      expect(ids).not.toContain(secret.id);
    }
    const mine = (await call("GET", docsUrl(w.projectId), w.dev.cookie)).json();
    expect(mine.items.map((d: { id: string }) => d.id)).toEqual(expect.arrayContaining([secret.id, open.id]));
  });

  it("lets an organization member outside a members project read organization documents only", async () => {
    const w = await world();
    const orgWide = await create(w.dev, w.projectId, { visibility: "organization" });
    const projectOnly = await create(w.dev, w.projectId, { visibility: "project" });
    // The project itself is hidden from a non-member, so its documents are too (404 on every route).
    expect((await call("GET", docsUrl(w.projectId), w.m.cookie)).statusCode).toBe(404);
    expect((await call("GET", docUrl(projectOnly.id), w.m.cookie)).statusCode).toBe(404);
    expect((await call("GET", docUrl(orgWide.id), w.m.cookie)).statusCode).toBe(404);
  });

  it("hides every document from another organization", async () => {
    const w = await world();
    const doc = await create(w.dev, w.projectId, { visibility: "organization" });
    expect((await call("GET", docUrl(doc.id), w.stranger.cookie)).statusCode).toBe(404);
    expect((await call("GET", docsUrl(w.projectId), w.stranger.cookie)).statusCode).toBe(404);
    expect((await patch(w.stranger, doc.id, 1, { title: "x" })).statusCode).toBe(404);
    expect((await call("GET", docUrl(randomUUID()), w.dev.cookie)).statusCode).toBe(404);
  });
});

describe("permissions and lists", () => {
  it("lets a viewer read but not write; filters, sorts and pages the list", async () => {
    const w = await world();
    expect((await call("POST", docsUrl(w.projectId), w.viewer.cookie, { title: "x" })).statusCode).toBe(403);
    const a = await create(w.dev, w.projectId, { title: "Alpha", type: "testing" });
    await create(w.dev, w.projectId, { title: "Beta", type: "deployment" });
    await create(w.dev, w.projectId, { title: "Gamma", type: "testing" });
    const synced = await repositoryDocument(w.orgId, w.projectId);

    const forViewer = (await call("GET", docUrl(a.id), w.viewer.cookie)).json();
    expect(forViewer).toMatchObject({ editable_fields: [], can_restore: false });
    expect((await patch(w.viewer, a.id, 1, { title: "x" })).statusCode).toBe(403);

    const byType = (
      await call("GET", docsUrl(w.projectId, "?type=testing&sort=title"), w.viewer.cookie)
    ).json();
    expect(byType.items.map((d: { title: string }) => d.title)).toEqual(["Alpha", "Gamma"]);
    expect(byType.total).toBe(2);

    const q = (await call("GET", docsUrl(w.projectId, "?q=amm"), w.viewer.cookie)).json();
    expect(q.items.map((d: { title: string }) => d.title)).toEqual(["Gamma"]);

    const fromRepo = (
      await call("GET", docsUrl(w.projectId, `?repository=${synced.repositoryId}`), w.viewer.cookie)
    ).json();
    expect(fromRepo.items.map((d: { id: string }) => d.id)).toEqual([synced.id]);
    const platform = (await call("GET", docsUrl(w.projectId, "?origin=platform"), w.viewer.cookie)).json();
    expect(platform.total).toBe(3);

    const page1 = (await call("GET", docsUrl(w.projectId, "?limit=2&sort=-title"), w.viewer.cookie)).json();
    expect(page1.items.map((d: { title: string }) => d.title)).toEqual(["Gamma", "Beta"]);
    expect(page1.total).toBe(4);
    const page2 = (
      await call(
        "GET",
        docsUrl(w.projectId, `?limit=2&sort=-title&cursor=${page1.next_cursor}`),
        w.viewer.cookie,
      )
    ).json();
    expect(page2.items.map((d: { title: string }) => d.title)).toEqual(["Alpha", "ADR 1"]);
    expect(page2.next_cursor).toBeNull();
  });
});
