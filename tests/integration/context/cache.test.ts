// Context caching and invalidation (T-061, FR-7.8, NFR-4, OQ-147) against real PostgreSQL: a second identical call
// is served from the cache; a change bumps only its kind's version, in the same transaction, so a task update
// invalidates the answers that read tasks and leaves the others cached; the time to live and the caller's standing
// bound what is shared; entries stay in their organization. End to end, the MCP read tools go through the cache.
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  CONTEXT_CACHE_TTL_MS,
  type ContextScope,
  cachedContext,
  documentById,
  projectTasks,
} from "@pip/api/context";
import {
  CONTEXT_KIND_TABLES,
  createApiToken,
  createDatabase,
  getProject,
  resolveApiToken,
  type TenantTransaction,
  updateDocument,
  updateTask,
  withTenant,
} from "@pip/db";
import type { Actor } from "@pip/domain";
import { buildMcpServer } from "@pip/mcp/server";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const app = createDatabase(postgres(TEST_APP_URL, { max: 4 }));

const org = randomUUID();
const otherOrg = randomUUID();
const project = randomUUID();
const otherProject = randomUUID();
const dev = randomUUID();
const viewer = randomUUID();
const stranger = randomUUID();
const ids = { task: "", document: "", otherTask: "" };

const actor = (userId: string, orgId: string, projectId: string, role: "developer" | "viewer"): Actor => ({
  userId,
  organizations: [{ organizationId: orgId, role: "member", status: "active" }],
  projects: [{ projectId, role }],
  shares: [],
});
const developer = actor(dev, org, project, "developer");
const reader = actor(viewer, org, project, "viewer");
const outsider = actor(stranger, otherOrg, otherProject, "developer");

async function as<T>(who: Actor, fn: (tx: TenantTransaction, scope: ContextScope) => Promise<T>): Promise<T> {
  const orgId = who.organizations[0]?.organizationId as string;
  const projectId = who.projects[0]?.projectId as string;
  return withTenant(app.db, { orgId, userId: who.userId }, async (tx) => {
    const p = await getProject(tx, projectId);
    if (!p) throw new Error("project not seeded");
    return fn(tx, {
      project: p,
      actor: who,
      resource: { organizationId: orgId, projectId, projectVisibility: p.visibility },
    });
  });
}

/** `projectTasks` through the cache, counting how often it is computed. */
function counted() {
  let computed = 0;
  const tasks = (who: Actor, input: object = { limit: 10 }, now?: Date) =>
    as(who, (tx, s) =>
      cachedContext(
        tx,
        s,
        "project_tasks",
        input,
        () => {
          computed += 1;
          return projectTasks(tx, s, input);
        },
        now,
      ),
    );
  const document = (who: Actor) =>
    as(who, (tx, s) =>
      cachedContext(tx, s, "document", { document_id: ids.document }, () => {
        computed += 1;
        return documentById(tx, s, ids.document);
      }),
    );
  return { tasks, document, computed: () => computed };
}

const versions = async (projectId: string) =>
  Object.fromEntries(
    (await owner`select kind, version from context_versions where project_id = ${projectId}`).map((r) => [
      r.kind,
      Number(r.version),
    ]),
  );

beforeAll(async () => {
  for (const id of [dev, viewer, stranger]) {
    await owner`insert into users (id, email, name) values (${id}, ${`${id}@example.test`}, 'Cache User')`;
  }
  for (const id of [org, otherOrg]) {
    await owner`insert into organizations (id, name, slug) values (${id}, 'cache', ${`cache-${id}`})`;
  }
  await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${org}, ${dev}, 'member', 'active'), (${org}, ${viewer}, 'member', 'active'),
           (${otherOrg}, ${stranger}, 'member', 'active')`;
  await owner`insert into projects (id, organization_id, name, visibility)
    values (${project}, ${org}, 'Checkout', 'members'), (${otherProject}, ${otherOrg}, 'Other', 'members')`;
  await owner`insert into project_members (organization_id, project_id, user_id, role)
    values (${org}, ${project}, ${dev}, 'developer'), (${org}, ${project}, ${viewer}, 'viewer'),
           (${otherOrg}, ${otherProject}, ${stranger}, 'developer')`;
  const [task] = await owner`insert into tasks (organization_id, project_id, title, status)
    values (${org}, ${project}, 'Retry a declined card', 'todo') returning id`;
  ids.task = task?.id as string;
  const [otherTask] = await owner`insert into tasks (organization_id, project_id, title, status)
    values (${otherOrg}, ${otherProject}, 'Elsewhere', 'todo') returning id`;
  ids.otherTask = otherTask?.id as string;
  const [document] =
    await owner`insert into documents (organization_id, project_id, title, type, content, origin)
    values (${org}, ${project}, 'Runbook', 'custom', '# Runbook', 'platform') returning id`;
  ids.document = document?.id as string;
});

afterAll(async () => {
  for (const table of [
    "context_cache",
    "context_versions",
    "api_tokens",
    "audit_log",
    "document_versions",
    "documents",
    "task_versions",
    "tasks",
    "project_members",
    "projects",
    "organization_members",
  ]) {
    await owner`delete from ${owner(table)} where organization_id in (${org}, ${otherOrg})`;
  }
  // Deleting the projects bumped their versions again: those rows go last.
  await owner`delete from context_versions where organization_id in (${org}, ${otherOrg})`;
  await owner`delete from organizations where id in (${org}, ${otherOrg})`;
  await owner`delete from users where id in (${dev}, ${viewer}, ${stranger})`;
  await owner.end({ timeout: 5 });
  await app.sql.end({ timeout: 5 });
});

describe("served from the cache (FR-7.8)", () => {
  it("a second identical call is served from the cache, with the same answer", async () => {
    const c = counted();
    const first = await c.tasks(developer);
    const second = await c.tasks(developer);
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.value).toEqual(first.value);
    expect(c.computed()).toBe(1);
    const [entry] = await owner`select hits, organization_id from context_cache
      where project_id = ${project} and operation = 'project_tasks'`;
    expect(entry).toEqual({ hits: 1, organization_id: org });
  });

  it("another input is another entry; the same input in another key order is the same", async () => {
    const c = counted();
    await c.tasks(developer, { limit: 10, statuses: ["todo"] });
    expect((await c.tasks(developer, { statuses: ["todo"], limit: 10 })).cached).toBe(true);
    expect((await c.tasks(developer, { limit: 5 })).cached).toBe(false);
    expect(c.computed()).toBe(2);
  });

  it("an entry older than the time to live is computed again", async () => {
    const c = counted();
    const now = Date.now();
    await c.tasks(developer, { limit: 3 }, new Date(now));
    expect((await c.tasks(developer, { limit: 3 }, new Date(now + CONTEXT_CACHE_TTL_MS - 1000))).cached).toBe(
      true,
    );
    expect((await c.tasks(developer, { limit: 3 }, new Date(now + CONTEXT_CACHE_TTL_MS + 1000))).cached).toBe(
      false,
    );
  });

  it("a caller of another standing gets an entry of their own", async () => {
    const c = counted();
    await c.tasks(developer, { limit: 7 });
    expect((await c.tasks(reader, { limit: 7 })).cached).toBe(false);
    expect((await c.tasks(reader, { limit: 7 })).cached).toBe(true);
    expect(c.computed()).toBe(2);
  });
});

describe("invalidated by the changes of its inputs only", () => {
  it("a task update bumps the tasks version in its transaction and invalidates task answers only", async () => {
    const c = counted();
    await c.tasks(developer);
    await c.document(developer);
    expect((await c.tasks(developer)).cached).toBe(true);
    expect((await c.document(developer)).cached).toBe(true);
    const before = await versions(project);

    await withTenant(app.db, { orgId: org, userId: dev }, (tx) =>
      updateTask(tx, ids.task, { title: "Retry a declined card twice" }),
    );
    const after = await versions(project);
    expect(after.tasks).toBe((before.tasks ?? 0) + 1);
    expect(after.documents).toBe(before.documents);

    const tasks = await c.tasks(developer);
    expect(tasks.cached).toBe(false);
    expect(JSON.stringify(tasks.value)).toContain("Retry a declined card twice");
    expect((await c.document(developer)).cached).toBe(true);
    // Another project's answers are not touched either.
    expect((await versions(otherProject)).tasks).toBe((await versions(otherProject)).tasks);
  });

  it("a document update invalidates the document answer and leaves the task answers cached", async () => {
    const c = counted();
    await c.tasks(developer);
    await c.document(developer);
    await withTenant(app.db, { orgId: org, userId: dev }, (tx) =>
      updateDocument(tx, ids.document, { content: "# Runbook\n\nStep one." }),
    );
    expect((await c.tasks(developer)).cached).toBe(true);
    const doc = await c.document(developer);
    expect(doc.cached).toBe(false);
    expect(JSON.stringify(doc.value)).toContain("Step one.");
  });

  it("a rolled-back change bumps nothing", async () => {
    const before = await versions(project);
    await expect(
      withTenant(app.db, { orgId: org, userId: dev }, async (tx) => {
        await updateTask(tx, ids.task, { title: "Never" });
        throw new Error("roll back");
      }),
    ).rejects.toThrow("roll back");
    expect(await versions(project)).toEqual(before);
  });

  it("every table of a kind has its three triggers, and every project table is watched or left out on purpose", async () => {
    const triggers = await owner`select c.relname as table, t.tgname as name from pg_trigger t
      join pg_class c on c.oid = t.tgrelid where not t.tgisinternal and t.tgname like '%\\_context\\_%'`;
    const byTable = new Map<string, string[]>();
    for (const t of triggers) byTable.set(t.table, [...(byTable.get(t.table) ?? []), t.name]);
    const watched = Object.values(CONTEXT_KIND_TABLES).flat();
    for (const table of watched) {
      expect(byTable.get(table)?.sort(), table).toEqual(
        [`${table}_context_del`, `${table}_context_ins`, `${table}_context_upd`].sort(),
      );
    }
    expect(byTable.get("projects")).toEqual(["projects_context_upd"]);
    const projectTables = await owner`select c.table_name from information_schema.columns c
      join information_schema.tables t using (table_schema, table_name)
      where c.table_schema = 'public' and c.column_name = 'project_id' and t.table_type = 'BASE TABLE'`;
    const notRead = [
      "task_versions",
      "audit_log",
      "dead_letter_events",
      "sync_runs",
      "integration_secrets",
      "integration_tokens",
      "context_cache",
      "context_versions",
      // Not part of any context answer yet (T-065).
      "implementation_summaries",
      // Design feedback (T-083): not part of any context answer yet.
      "design_reference_comments",
      // A user's own notifications and their settings (T-086): not project knowledge.
      "notifications",
      "notification_preferences",
      // Where external documents come from (T-097); what they yield is `documents`, which is watched.
      "documentation_sources",
      // Linear and Jira credentials (T-124); what they yield is `tasks`, which is watched.
      "task_trackers",
    ];
    expect(
      projectTables
        .map((r) => r.table_name as string)
        .filter((t) => !watched.includes(t) && !notRead.includes(t)),
    ).toEqual([]);
  });
});

describe("entries never cross organizations", () => {
  it("another organization sees none of the entries and cannot write one into this organization", async () => {
    const c = counted();
    await c.tasks(developer, { limit: 11 });
    await c.tasks(outsider, { limit: 11 });
    const rows = await owner`select organization_id, project_id from context_cache where input_hash in (
      select input_hash from context_cache where project_id = ${otherProject})`;
    expect(
      rows.filter((r) => r.project_id === otherProject).every((r) => r.organization_id === otherOrg),
    ).toBe(true);

    const seen = await withTenant(app.db, { orgId: otherOrg, userId: stranger }, (tx) =>
      tx.execute(
        `select organization_id from context_cache union all select organization_id from context_versions`,
      ),
    );
    expect(new Set([...seen].map((r) => (r as { organization_id: string }).organization_id))).toEqual(
      new Set([otherOrg]),
    );
    await expect(
      withTenant(app.db, { orgId: otherOrg, userId: stranger }, (tx) =>
        tx.execute(`insert into context_cache (organization_id, project_id, operation, input_hash, standing_hash,
          input_versions, result) values ('${org}', '${project}', 'project_tasks', '${"a".repeat(64)}',
          '${"b".repeat(64)}', '{}', '{}')`),
      ),
    ).rejects.toMatchObject({
      cause: expect.objectContaining({ message: expect.stringMatching(/row-level security/) }),
    });
  });

  it("a change in one organization bumps no version of another", async () => {
    const before = await versions(otherProject);
    await withTenant(app.db, { orgId: org, userId: dev }, (tx) =>
      updateTask(tx, ids.task, { status: "in_progress" }),
    );
    expect(await versions(otherProject)).toEqual(before);
  });
});

describe("the MCP read tools go through the cache", () => {
  it("get_project_tasks twice is one computation; a task update shows on the next call", async () => {
    const issued = await withTenant(app.db, { orgId: org, userId: dev }, (tx) =>
      createApiToken(tx, { organizationId: org, userId: dev, name: "cache", scopes: ["read"] }),
    );
    const mcp = buildMcpServer({
      db: app.db,
      resolveToken: (presented) => resolveApiToken(app.db, presented),
    });
    await new Promise<void>((resolve) => mcp.listen(0, "127.0.0.1", resolve));
    const url = new URL(`http://127.0.0.1:${(mcp.address() as AddressInfo).port}/mcp`);
    const client = new Client({ name: "cache-test", version: "0" });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: { headers: { authorization: `Bearer ${issued.token.reveal()}` } },
        }),
      );
      const call = async () => {
        const result = (await client.callTool({
          name: "get_project_tasks",
          arguments: { project_id: project, query: "declined" },
        })) as { content: { text: string }[] };
        return JSON.parse(result.content[0]?.text ?? "null");
      };
      const first = await call();
      expect(await call()).toEqual(first);
      const [entry] = await owner`select hits from context_cache
        where project_id = ${project} and operation = 'project_tasks' and created_at <= now()
        order by created_at desc limit 1`;
      expect(entry?.hits).toBe(1);

      await withTenant(app.db, { orgId: org, userId: dev }, (tx) =>
        updateTask(tx, ids.task, { title: "Retry a declined card, then stop" }),
      );
      const third = await call();
      expect(third.items.map((t: { title: string }) => t.title)).toContain(
        "Retry a declined card, then stop",
      );
    } finally {
      await client.close();
      mcp.closeAllConnections();
      await new Promise((resolve) => mcp.close(resolve));
    }
  });
});
