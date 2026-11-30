// Task schema and history (T-022, FR-2.2, FR-2.11, FR-2.14, FR-5.5) against real PostgreSQL (make test-integration).
// Tenants are seeded as the owner (RLS does not apply to the table owner); tasks are written as the app role.
import { randomUUID } from "node:crypto";
import {
  createDatabase,
  createTask,
  milestones,
  type NewTask,
  type Task,
  type TenantTransaction,
  taskComments,
  taskDependencies,
  tasks,
  taskVersions,
  updateTask,
} from "@pip/db";
import { asc, eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

// Children first: the order rows are deleted in.
const TASK_TABLES = ["task_versions", "task_comments", "task_dependencies", "tasks", "milestones"] as const;

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
// Two connections, so concurrent updates really run in parallel.
const app = createDatabase(postgres(TEST_APP_URL, { max: 2 }));

// Drizzle wraps driver errors; the PostgreSQL message is on `cause`.
const pgError = (pattern: RegExp) =>
  expect.objectContaining({ cause: expect.objectContaining({ message: expect.stringMatching(pattern) }) });

interface Tenant {
  org: string;
  user: string;
  project: string;
  otherProject: string;
  /** Two integrations (two repositories) of `project`. */
  integrations: [string, string];
}

async function seedTenant(label: string): Promise<Tenant> {
  const t: Tenant = {
    org: randomUUID(),
    user: randomUUID(),
    project: randomUUID(),
    otherProject: randomUUID(),
    integrations: [randomUUID(), randomUUID()],
  };
  await owner`insert into users (id, email, name) values (${t.user}, ${`${t.user}@example.test`}, ${label})`;
  await owner`insert into organizations (id, name, slug) values (${t.org}, ${label}, ${`${label}-${t.org}`})`;
  await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${t.org}, ${t.user}, 'owner', 'active')`;
  for (const project of [t.project, t.otherProject]) {
    await owner`insert into projects (id, organization_id, name) values (${project}, ${t.org}, ${label})`;
  }
  for (const integration of t.integrations) {
    const repository = randomUUID();
    await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
      values (${repository}, ${t.org}, ${t.project}, 'github', ${repository}, 'https://github.com/x/y', 'main')`;
    await owner`insert into repository_integrations (id, organization_id, project_id, repository_id, adapter_type, adapter_version)
      values (${integration}, ${t.org}, ${t.project}, ${repository}, 'markdown', '1.0.0')`;
  }
  return t;
}

let a: Tenant;
let b: Tenant;

beforeAll(async () => {
  a = await seedTenant("tasks-a");
  b = await seedTenant("tasks-b");
});

afterAll(async () => {
  const tenants = [a, b].filter(Boolean);
  const orgs = tenants.map((t) => t.org);
  for (const table of [
    ...TASK_TABLES,
    "repository_integrations",
    "repositories",
    "projects",
    "organization_members",
  ]) {
    await owner`delete from ${owner(table)} where organization_id = any(${orgs})`;
  }
  await owner`delete from organizations where id = any(${orgs})`;
  await owner`delete from users where id = any(${tenants.map((t) => t.user)})`;
  await owner.end({ timeout: 5 });
  await app.sql.end({ timeout: 5 });
});

const as = <T>(t: Tenant, fn: (tx: TenantTransaction) => Promise<T>) =>
  app.withTenant({ orgId: t.org, userId: t.user }, fn);
const native = (t: Tenant, extra: Partial<NewTask> = {}): NewTask => ({
  organizationId: t.org,
  projectId: t.project,
  title: "Native task",
  ...extra,
});
const synced = (t: Tenant, externalId: string, extra: Partial<NewTask> = {}): NewTask => ({
  ...native(t),
  integrationId: t.integrations[0],
  externalId,
  sourceType: "markdown",
  sourceReference: `TASKS.md#${externalId}`,
  ...extra,
});
const create = (t: Tenant, values: NewTask): Promise<Task> => as(t, (tx) => createTask(tx, values));
const history = (t: Tenant, taskId: string) =>
  as(t, (tx) =>
    tx.select().from(taskVersions).where(eq(taskVersions.taskId, taskId)).orderBy(asc(taskVersions.version)),
  );

describe("columns (FR-2.2, FR-2.14)", () => {
  it("a synchronized task keeps every canonical field and its source", async () => {
    const [milestone] = await as(a, (tx) =>
      tx
        .insert(milestones)
        .values({ organizationId: a.org, projectId: a.project, name: "M1", targetDate: "2026-12-31" })
        .returning(),
    );
    const values = synced(a, "TASK-FULL", {
      description: "Body",
      type: "bug",
      status: "in_progress",
      originalStatus: "doing",
      priority: "high",
      labels: ["api", "db"],
      assigneeId: a.user,
      milestoneId: milestone?.id ?? null,
      startDate: "2026-12-01",
      dueDate: "2026-12-10",
      sourcePath: "TASKS.md",
      sourceUrl: "https://github.com/x/y/blob/abc/TASKS.md",
      sourceVersion: "abc123",
      sourceUpdatedAt: new Date("2026-11-28T10:00:00Z"),
    });
    const task = await create(a, values);
    const [stored] = await as(a, (tx) => tx.select().from(tasks).where(eq(tasks.id, task.id)));
    expect(stored).toMatchObject({ ...values, source: a.integrations[0], version: 1 });
    expect(stored?.createdAt).toBeInstanceOf(Date);
    expect(stored?.updatedAt).toBeInstanceOf(Date);
  });

  it("a platform-native task needs no external id, dates or source", async () => {
    expect(await create(a, native(a))).toMatchObject({
      source: "platform",
      sourceType: "platform",
      externalId: null,
      originalStatus: null,
      type: "task",
      status: "backlog",
      labels: [],
      milestoneId: null,
      startDate: null,
      dueDate: null,
    });
  });

  it.each([
    ["status", { status: "wip" }, /tasks_status_check/],
    ["type", { type: "epic" }, /tasks_type_check/],
    ["priority", { priority: "asap" }, /tasks_priority_check/],
    ["start after due", { startDate: "2026-12-02", dueDate: "2026-12-01" }, /tasks_dates_check/],
    ["foreign source type", { sourceType: "markdown" }, /tasks_source_type_check/],
  ])("rejects %s", async (_, extra, error) => {
    await expect(create(a, native(a, extra))).rejects.toEqual(pgError(error));
  });

  it("a synchronized task needs an external id and a source reference", async () => {
    for (const missing of [{ externalId: null }, { sourceReference: null }]) {
      await expect(create(a, synced(a, "TASK-NOREF", missing))).rejects.toEqual(
        pgError(/tasks_source_reference_check/),
      );
    }
  });

  it("a source's own dates are stored even when start is after due", async () => {
    const task = await create(a, synced(a, "TASK-DATES", { startDate: "2026-12-02", dueDate: "2026-12-01" }));
    expect(task).toMatchObject({ startDate: "2026-12-02", dueDate: "2026-12-01" });
  });
});

describe("unique (project_id, source, external_id)", () => {
  it("rejects a duplicate from the same source", async () => {
    await create(a, synced(a, "TASK-DUP"));
    await expect(create(a, synced(a, "TASK-DUP"))).rejects.toEqual(
      pgError(/tasks_project_source_external_key/),
    );
  });

  it("works as an ON CONFLICT target", async () => {
    await create(a, synced(a, "TASK-CONFLICT"));
    const rows = await as(a, (tx) =>
      tx
        .insert(tasks)
        .values(synced(a, "TASK-CONFLICT"))
        .onConflictDoNothing({ target: [tasks.projectId, tasks.source, tasks.externalId] })
        .returning(),
    );
    expect(rows).toHaveLength(0);
  });

  it("two repositories of one project may use the same external id (FR-1.7)", async () => {
    const first = await create(a, synced(a, "TASK-1"));
    const second = await create(a, synced(a, "TASK-1", { integrationId: a.integrations[1] }));
    expect(second.id).not.toBe(first.id);
  });

  it("applies to platform-native tasks that have an external id", async () => {
    await create(a, native(a, { externalId: "N-1" }));
    await expect(create(a, native(a, { externalId: "N-1" }))).rejects.toEqual(
      pgError(/tasks_project_source_external_key/),
    );
    expect(await create(a, native(a, { externalId: "N-1", projectId: a.otherProject }))).toBeDefined();
  });
});

describe("history (FR-5.5)", () => {
  it("creation writes version 1 with the acting user", async () => {
    const task = await create(a, native(a, { labels: ["x"] }));
    const rows = await history(a, task.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ version: 1, status: "backlog", changedBy: a.user });
    expect(rows[0]?.changedFields).toEqual(["title", "type", "status", "labels"]);
    expect(rows[0]?.snapshot).toMatchObject({ title: "Native task", labels: ["x"], dueDate: null });
  });

  it("each update writes one version row and keeps the earlier ones", async () => {
    const task = await create(a, native(a));
    const updated = await as(a, (tx) =>
      updateTask(tx, task.id, { status: "in_progress", dueDate: "2026-12-24" }),
    );
    expect(updated).toMatchObject({ version: 2, status: "in_progress", dueDate: "2026-12-24" });
    await as(a, (tx) => updateTask(tx, task.id, { dueDate: null }));

    const rows = await history(a, task.id);
    expect(rows.map((r) => [r.version, r.status, r.changedFields])).toEqual([
      [1, "backlog", ["title", "type", "status"]],
      [2, "in_progress", ["status", "dueDate"]],
      [3, "in_progress", ["dueDate"]],
    ]);
    expect(rows.map((r) => (r.snapshot as { dueDate: string | null }).dueDate)).toEqual([
      null,
      "2026-12-24",
      null,
    ]);
  });

  it("a patch that changes nothing writes no version", async () => {
    const at = new Date("2026-11-28T10:00:00Z");
    const task = await create(a, synced(a, "TASK-NOOP", { labels: ["x"], sourceUpdatedAt: at }));
    const same = await as(a, (tx) =>
      updateTask(tx, task.id, {
        title: task.title,
        labels: ["x"],
        sourceUpdatedAt: new Date(at),
        description: undefined,
      }),
    );
    expect(same).toEqual(task);
    expect(await history(a, task.id)).toHaveLength(1);
  });

  it("a system job without a user leaves changed_by empty", async () => {
    const task = await app.withTenant({ orgId: a.org }, (tx) => createTask(tx, native(a)));
    expect((await history(a, task.id))[0]?.changedBy).toBeNull();
  });

  it("identity fields cannot be changed through a patch", async () => {
    const task = await create(a, native(a));
    const patch = { title: "Renamed", projectId: a.otherProject, externalId: "x", version: 99 };
    const updated = await as(a, (tx) => updateTask(tx, task.id, patch));
    expect(updated).toMatchObject({
      title: "Renamed",
      projectId: a.project,
      externalId: null,
      version: 2,
    });
  });

  it("no version row, no update: a failing history insert leaves the task unchanged", async () => {
    const task = await create(a, native(a));
    // Occupy version 2, so the helper's history insert fails after its task update.
    await owner`insert into task_versions (organization_id, project_id, task_id, version, status, changed_fields, snapshot)
      values (${a.org}, ${a.project}, ${task.id}, 2, 'backlog', '{}', '{}')`;
    await expect(as(a, (tx) => updateTask(tx, task.id, { title: "Lost" }))).rejects.toEqual(
      pgError(/task_versions_task_version_key/),
    );
    const [stored] = await as(a, (tx) => tx.select().from(tasks).where(eq(tasks.id, task.id)));
    expect(stored).toEqual(task);
  });

  it("no update, no version row: a rolled back transaction leaves neither", async () => {
    const task = await create(a, native(a));
    await expect(
      as(a, async (tx) => {
        await updateTask(tx, task.id, { title: "Lost" });
        throw new Error("later step failed");
      }),
    ).rejects.toThrow("later step failed");
    const [stored] = await as(a, (tx) => tx.select().from(tasks).where(eq(tasks.id, task.id)));
    expect(stored).toEqual(task);
    expect(await history(a, task.id)).toHaveLength(1);
  });

  it("concurrent updates get consecutive versions", async () => {
    const task = await create(a, native(a));
    await Promise.all([
      as(a, (tx) => updateTask(tx, task.id, { title: "Concurrent" })),
      as(a, (tx) => updateTask(tx, task.id, { priority: "low" })),
    ]);
    expect((await history(a, task.id)).map((r) => r.version)).toEqual([1, 2, 3]);
    const [stored] = await as(a, (tx) => tx.select().from(tasks).where(eq(tasks.id, task.id)));
    expect(stored).toMatchObject({ title: "Concurrent", priority: "low", version: 3 });
  });
});

describe("tenant isolation", () => {
  it.each(TASK_TABLES)("%s has row level security and the tenant_isolation policy", async (table) => {
    const [row] = await owner`
      select c.relrowsecurity as rls,
        exists (select 1 from pg_policies p where p.tablename = c.relname and p.policyname = 'tenant_isolation') as policy
      from pg_class c where c.relname = ${table} and c.relnamespace = 'public'::regnamespace`;
    expect(row).toEqual({ rls: true, policy: true });
  });

  it("a cross-org select returns nothing, and neither does one outside withTenant", async () => {
    for (const t of [a, b]) {
      const first = await create(t, native(t));
      const second = await create(t, native(t));
      const scope = { organizationId: t.org, projectId: t.project };
      await as(t, async (tx) => {
        await tx.insert(milestones).values({ ...scope, name: "M" });
        await tx.insert(taskComments).values({ ...scope, taskId: first.id, authorId: t.user, body: "Hi" });
        await tx
          .insert(taskDependencies)
          .values({ ...scope, blockingTaskId: first.id, blockedTaskId: second.id });
      });
    }
    for (const table of TASK_TABLES) {
      const query = sql`select distinct organization_id as org from ${sql.identifier(table)}`;
      for (const t of [a, b]) {
        expect([...(await as(t, (tx) => tx.execute(query)))]).toEqual([{ org: t.org }]);
      }
      expect(await app.db.execute(query)).toHaveLength(0);
    }
  });

  it("updateTask does not reach another organization's task", async () => {
    const task = await create(b, native(b));
    expect(await as(a, (tx) => updateTask(tx, task.id, { title: "Hijacked" }))).toBeNull();
    const [stored] = await as(b, (tx) => tx.select().from(tasks).where(eq(tasks.id, task.id)));
    expect(stored).toEqual(task);
  });

  it("rejects a task written into another organization", async () => {
    await expect(as(a, (tx) => createTask(tx, native(b)))).rejects.toEqual(pgError(/row-level security/));
  });

  it("a task stays in its organization: project, integration, milestone and assignee", async () => {
    const [milestone] = await as(b, (tx) =>
      tx.insert(milestones).values({ organizationId: b.org, projectId: b.project, name: "B" }).returning(),
    );
    const cases: [NewTask, RegExp][] = [
      [native(a, { projectId: b.project }), /tasks_project_fk/],
      [synced(a, "TASK-X", { integrationId: b.integrations[0] }), /tasks_integration_fk/],
      [native(a, { milestoneId: milestone?.id ?? null }), /tasks_milestone_fk/],
      [native(a, { assigneeId: b.user }), /tasks_assignee_fk/],
    ];
    for (const [values, error] of cases) {
      await expect(create(a, values)).rejects.toEqual(pgError(error));
    }
  });
});

describe("milestones, comments and dependencies (FR-2.11)", () => {
  it("a milestone belongs to the task's project", async () => {
    const [milestone] = await as(a, (tx) =>
      tx
        .insert(milestones)
        .values({ organizationId: a.org, projectId: a.otherProject, name: "Elsewhere" })
        .returning(),
    );
    expect(milestone).toMatchObject({ status: "planned", position: 0 });
    await expect(create(a, native(a, { milestoneId: milestone?.id ?? null }))).rejects.toEqual(
      pgError(/tasks_milestone_fk/),
    );
  });

  it("milestone status rejects unknown values", async () => {
    await expect(
      as(a, (tx) =>
        tx
          .insert(milestones)
          .values({ organizationId: a.org, projectId: a.project, name: "M", status: "late" }),
      ),
    ).rejects.toEqual(pgError(/milestones_status_check/));
  });

  it("a dependency links two different tasks of one project, once", async () => {
    const [one, two, elsewhere] = [
      await create(a, native(a)),
      await create(a, native(a)),
      await create(a, native(a, { projectId: a.otherProject })),
    ];
    const link = (blockingTaskId: string, blockedTaskId: string) =>
      as(a, (tx) =>
        tx
          .insert(taskDependencies)
          .values({ organizationId: a.org, projectId: a.project, blockingTaskId, blockedTaskId }),
      );
    await link(one.id, two.id);
    await expect(link(one.id, two.id)).rejects.toEqual(pgError(/task_dependencies_pair_key/));
    await expect(link(one.id, one.id)).rejects.toEqual(pgError(/task_dependencies_self_check/));
    await expect(link(one.id, elsewhere.id)).rejects.toEqual(pgError(/task_dependencies_blocked_fk/));
  });
});
