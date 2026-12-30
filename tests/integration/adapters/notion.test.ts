// Notion as a documentation source (T-097, FR-11.7, FR-11.1, FR-11.4; OQ-151, OQ-175) against real PostgreSQL and a
// Notion API double: a manager adds a source through the API (its token stored encrypted, never answered back,
// audited); the documentation job imports its pages as `external_service` documents with a category (a database's
// `Category` select, the source's mapping of the parent page, else `custom` / `general`) and the page URL; a page
// edited at Notion becomes the next version, an unchanged one writes nothing; a removed source is no longer read.
import { randomBytes, randomUUID } from "node:crypto";
import { type AuthConfig, buildServer, CaptureMailer } from "@pip/api/server";
import { createDatabase, createSql, Keyring } from "@pip/db";
import { runDocumentationSync } from "@pip/worker/jobs/documentation";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = createSql(TEST_OWNER_URL);
const appSql = createSql(TEST_APP_URL);
const { db } = createDatabase(appSql);
const keyring = new Keyring(randomBytes(32).toString("hex"));
const config: AuthConfig = {
  secret: randomBytes(32).toString("hex"),
  publicUrl: "http://localhost:3000",
  secureCookies: false,
  rateLimit: { windowSeconds: 60, max: 1000 },
};
const quiet = () => {};
const TOKEN = `ntn_${randomBytes(20).toString("hex")}`;

let app: FastifyInstance;
let cookie: string;
let orgId: string;
let projectId: string;
let sourceId: string;

// Notion ids (32 hex digits); the API answers them dashed.
const hex = () => randomBytes(16).toString("hex");
const dashed = (id: string) =>
  `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
const HANDBOOK = hex();
const CHILD = hex();
const DATABASE = hex();
const DB_ARCH = hex();
const DB_RUNBOOK = hex();

const rich = (text: string, annotations: Record<string, boolean> = {}) => [
  { plain_text: text, annotations, href: null },
];
const title = (text: string) => ({ Name: { type: "title", title: rich(text) } });

/** What the double serves: pages by id, blocks by page id, database rows. */
const pages = new Map<string, Record<string, unknown>>();
const blocks = new Map<string, Record<string, unknown>[]>();
const requests: string[] = [];

function seed() {
  pages.set(HANDBOOK, {
    id: dashed(HANDBOOK),
    url: `https://www.notion.so/acme/Handbook-${HANDBOOK}`,
    last_edited_time: "2026-12-20T10:00:00.000Z",
    parent: { type: "workspace", workspace: true },
    properties: title("Handbook"),
  });
  blocks.set(HANDBOOK, [
    { id: hex(), type: "heading_1", heading_1: { rich_text: rich("Handbook") } },
    { id: hex(), type: "paragraph", paragraph: { rich_text: rich("How we work.", { bold: true }) } },
    { id: dashed(CHILD), type: "child_page", child_page: { title: "Release checklist" } },
  ]);
  pages.set(CHILD, {
    id: dashed(CHILD),
    url: `https://www.notion.so/acme/Release-checklist-${CHILD}`,
    last_edited_time: "2026-12-20T10:05:00.000Z",
    parent: { type: "page_id", page_id: dashed(HANDBOOK) },
    properties: title("Release checklist"),
  });
  blocks.set(CHILD, [
    { id: hex(), type: "to_do", to_do: { rich_text: rich("Tag the release"), checked: true } },
    { id: hex(), type: "to_do", to_do: { rich_text: rich("Write the notes"), checked: false } },
  ]);
  for (const [id, name, category] of [
    [DB_ARCH, "System design", "architecture"],
    [DB_RUNBOOK, "On-call runbook", "Runbook"],
  ] as const) {
    pages.set(id, {
      id: dashed(id),
      url: `https://www.notion.so/acme/${id}`,
      last_edited_time: "2026-12-19T09:00:00.000Z",
      parent: { type: "database_id", database_id: dashed(DATABASE) },
      properties: { ...title(name), Category: { type: "select", select: { name: category } } },
    });
    blocks.set(id, [{ id: hex(), type: "paragraph", paragraph: { rich_text: rich(`${name} text.`) } }]);
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function notionApi(url: string, init?: RequestInit): Promise<Response> {
  const u = new URL(url);
  requests.push(`${init?.method ?? "GET"} ${u.pathname}`);
  const headers = new Headers(init?.headers);
  if (headers.get("authorization") !== `Bearer ${TOKEN}` || headers.get("notion-version") !== "2022-06-28") {
    return json({ object: "error", code: "unauthorized" }, 401);
  }
  const key = (id: string) => id.replace(/-/g, "");
  let m = /^\/v1\/pages\/([^/]+)$/.exec(u.pathname);
  if (m) {
    const page = pages.get(key(decodeURIComponent(m[1] as string)));
    return page ? json(page) : json({ code: "object_not_found" }, 404);
  }
  m = /^\/v1\/blocks\/([^/]+)\/children$/.exec(u.pathname);
  if (m) return json({ results: blocks.get(key(decodeURIComponent(m[1] as string))) ?? [], has_more: false });
  m = /^\/v1\/databases\/([^/]+)\/query$/.exec(u.pathname);
  if (m && key(decodeURIComponent(m[1] as string)) === DATABASE) {
    return json({ results: [pages.get(DB_ARCH), pages.get(DB_RUNBOOK)], has_more: false });
  }
  return json({ code: "object_not_found" }, 404);
}

const runJob = () =>
  runDocumentationSync(db, {
    keyring,
    organizationIds: [orgId],
    fetch: notionApi,
    notionApiUrl: "https://api.notion.test/v1",
    log: quiet,
  });

const call = (method: "GET" | "POST" | "DELETE", url: string, payload?: object, who = cookie) =>
  app.inject({ method, url, cookies: { pip_session: who }, ...(payload ? { payload } : {}) });

async function signUp(name: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up",
    payload: {
      name,
      email: `user-${randomUUID()}@example.test`,
      password: "correct horse battery",
      organization_name: `Notion ${randomUUID().slice(0, 8)}`,
    },
  });
  expect(res.statusCode).toBe(201);
  return {
    orgId: res.json().memberships[0].organization.id as string,
    cookie: res.cookies.find((c) => c.name === "pip_session")?.value as string,
  };
}

const stored = () =>
  owner`select external_id, title, type, format, origin, content, source_url, source_reference, metadata, version
    from documents where project_id = ${projectId} order by title`;

beforeAll(async () => {
  await owner`delete from auth_rate_limits`;
  seed();
  app = buildServer({ checks: {}, auth: { db, config, mailer: new CaptureMailer({ log: quiet }) }, keyring });
  ({ orgId, cookie } = await signUp("Olive Owner"));
  const project = await call("POST", "/api/projects", { organization_id: orgId, name: "Docs" });
  projectId = project.json().id;
});

afterAll(async () => {
  await app.close();
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

describe("adding a source", () => {
  it("stores the token encrypted, never answers it, and audits the source", async () => {
    const res = await call("POST", `/api/projects/${projectId}/documentation-sources`, {
      provider: "notion",
      name: "Acme handbook",
      token: TOKEN,
      pages: [HANDBOOK],
      databases: [dashed(DATABASE)],
      categories: { [HANDBOOK]: "requirements" },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.body).not.toContain(TOKEN);
    sourceId = res.json().id;
    expect(res.json()).toMatchObject({ provider: "notion", status: "pending", last_synced_at: null });

    const [row] =
      await owner`select token_ciphertext, token_key_id from documentation_sources where id = ${sourceId}`;
    expect(Buffer.from(row?.token_ciphertext as Buffer).includes(Buffer.from(TOKEN))).toBe(false);
    expect(row?.token_key_id).toBe(keyring.currentKeyId);
    const [audit] = await owner`select action, after from audit_log
      where organization_id = ${orgId} and action = 'documentation_source.created'`;
    expect(JSON.stringify(audit?.after)).not.toContain(TOKEN);

    const list = await call("GET", `/api/projects/${projectId}/documentation-sources`);
    expect(list.json().items).toHaveLength(1);
    expect(list.body).not.toContain(TOKEN);
  });

  it("is for managers only, and needs a page or a database", async () => {
    const other = await signUp("Oz Outsider");
    const res = await call(
      "GET",
      `/api/projects/${projectId}/documentation-sources`,
      undefined,
      other.cookie,
    );
    expect(res.statusCode).toBe(404);
    const empty = await call("POST", `/api/projects/${projectId}/documentation-sources`, {
      provider: "notion",
      name: "Nothing",
      token: TOKEN,
    });
    expect(empty.statusCode).toBe(400);
  });
});

describe("the documentation job (FR-11.7)", () => {
  it("imports each page with its category and source URL", async () => {
    const report = await runJob();
    expect(report).toMatchObject({ sources: 1, created: 4, failed: [] });
    const docs = await stored();
    expect(docs.map((d) => [d.title, d.type, d.metadata.original_type ?? null])).toEqual([
      // The root page has no Category and its parent is the workspace: `general` (OQ-151).
      ["Handbook", "custom", "general"],
      ["On-call runbook", "custom", "Runbook"],
      // A child page takes the source's category for its parent page.
      ["Release checklist", "requirements", null],
      ["System design", "architecture", null],
    ]);
    const handbook = docs.find((d) => d.title === "Handbook");
    expect(handbook).toMatchObject({
      external_id: `notion:${HANDBOOK}`,
      origin: "external_service",
      format: "markdown",
      source_url: `https://www.notion.so/acme/Handbook-${HANDBOOK}`,
      source_reference: HANDBOOK,
      version: 1,
      metadata: { source_type: "notion", documentation_source_id: sourceId },
    });
    expect(handbook?.content).toBe("# Handbook\n\n**How we work.**\n\n*Page: Release checklist*\n");
    expect(docs.find((d) => d.title === "Release checklist")?.content).toBe(
      "- [x] Tag the release\n- [ ] Write the notes\n",
    );
    const [source] =
      await owner`select status, last_synced_at from documentation_sources where id = ${sourceId}`;
    expect(source?.status).toBe("active");
    expect(source?.last_synced_at).not.toBeNull();
  });

  it("writes the next version for a page edited at Notion, nothing for unchanged ones", async () => {
    pages.set(HANDBOOK, { ...pages.get(HANDBOOK), last_edited_time: "2026-12-22T12:00:00.000Z" });
    blocks.set(HANDBOOK, [
      { id: hex(), type: "heading_1", heading_1: { rich_text: rich("Handbook") } },
      { id: hex(), type: "paragraph", paragraph: { rich_text: rich("How we work, revised.") } },
      { id: dashed(CHILD), type: "child_page", child_page: { title: "Release checklist" } },
    ]);
    const report = await runJob();
    expect(report).toMatchObject({ created: 0, updated: 1, unchanged: 3 });
    const docs = await stored();
    expect(docs.map((d) => [d.title, d.version])).toEqual([
      ["Handbook", 2],
      ["On-call runbook", 1],
      ["Release checklist", 1],
      ["System design", 1],
    ]);
    const versions = await owner`select v.version, v.content from document_versions v
      join documents d on d.id = v.document_id where d.external_id = ${`notion:${HANDBOOK}`} order by v.version`;
    expect(versions.map((v) => v.version)).toEqual([1, 2]);
    expect(versions[1]?.content).toBe("# Handbook\n\nHow we work, revised.\n\n*Page: Release checklist*\n");
    // Owned by its source: the platform editor refuses it.
    const [doc] = await owner`select id from documents where external_id = ${`notion:${HANDBOOK}`}`;
    const edit = await app.inject({
      method: "PATCH",
      url: `/api/documents/${doc?.id}`,
      cookies: { pip_session: cookie },
      headers: { "if-match": "2" },
      payload: { content: "edited here" },
    });
    expect(edit.statusCode).toBe(422);
    expect(edit.json()).toMatchObject({ error: "source_owned" });
  });

  it("marks a source error when Notion refuses its token, and reads a removed source no more", async () => {
    const bad = await call("POST", `/api/projects/${projectId}/documentation-sources`, {
      provider: "notion",
      name: "Wrong token",
      token: `${TOKEN}-wrong`,
      pages: [HANDBOOK],
    });
    expect(bad.statusCode).toBe(201);
    await expect(runJob()).rejects.toThrow(/documentation failed for 1 source/);
    const [failed] =
      await owner`select status, last_error from documentation_sources where id = ${bad.json().id}`;
    expect(failed).toMatchObject({ status: "error" });
    expect(failed?.last_error).toContain("HTTP 401");

    for (const id of [sourceId, bad.json().id]) {
      const removed = await call("DELETE", `/api/projects/${projectId}/documentation-sources/${id}`);
      expect(removed.statusCode).toBe(204);
    }
    requests.length = 0;
    const report = await runJob();
    expect(report.sources).toBe(0);
    expect(requests).toEqual([]);
    // Its documents stay.
    expect(await stored()).toHaveLength(4);
    const audit = await owner`select before from audit_log
      where organization_id = ${orgId} and action = 'documentation_source.removed' order by created_at`;
    expect(audit[0]?.before).toEqual({ provider: "notion", name: "Acme handbook" });
  });
});
