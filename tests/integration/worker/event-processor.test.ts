// Event processor (T-051, FR-2.1, FR-2.14, FR-9.1, FR-9.8, FR-9.9, BR-006, AC-5, AC-6, AC-8) against real
// PostgreSQL and Redis (make test-integration). Events are stored as intake stores them (`recordEvents`) and
// processed in the tenant scope; the last block runs them through the `events` queue, failure and replay.
import { randomUUID } from "node:crypto";
import type { ProjectChangeNotice } from "@pip/contracts";
import {
  createDatabase,
  listConflicts,
  type NewProjectEvent,
  type ProjectEvent,
  recordEvents,
  type TenantContext,
  withTenant,
} from "@pip/db";
import { handleEventJob, processEvent } from "@pip/worker/processors";
import { createQueue, type JobHandler, replayDeadLetters, startQueueWorker } from "@pip/worker/runtime";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:56379";

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const listener = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const ownerDb = createDatabase(postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} }));
const app = createDatabase(postgres(TEST_APP_URL, { max: 2 }));

const org = randomUUID();
const project = randomUUID();
const repository = randomUUID();
/** The Markdown adapter's integration: the task source. */
const integration = randomUUID();
/** A second integration whose configuration hands `priority` to the platform (OQ-090). */
const overridden = randomUUID();
const otherRepository = randomUUID();
const tenant: TenantContext = { orgId: org, userId: null };

const notices: ProjectChangeNotice[] = [];

beforeAll(async () => {
  await owner`insert into organizations (id, name, slug) values (${org}, 'processor', ${`processor-${org}`})`;
  await owner`insert into projects (id, organization_id, name) values (${project}, ${org}, 'processor')`;
  for (const [repo, integ, config] of [
    [repository, integration, {}],
    [otherRepository, overridden, { authority: { task: { fields: { priority: "platform" } } } }],
  ] as const) {
    await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
      values (${repo}, ${org}, ${project}, 'github', ${repo}, 'https://github.com/x/y', 'main')`;
    await owner`insert into repository_integrations (id, organization_id, project_id, repository_id, adapter_type, adapter_version, configuration)
      values (${integ}, ${org}, ${project}, ${repo}, 'markdown', '1.0.0', ${owner.json(config)})`;
  }
  await listener.listen("project_changes", (payload) => {
    const notice = JSON.parse(payload) as ProjectChangeNotice;
    if (notice.project_id === project) notices.push(notice);
  });
});

afterAll(async () => {
  for (const table of [
    "sync_conflicts",
    "task_versions",
    "tasks",
    "dead_letter_events",
    "sync_results",
    "project_events",
    "repository_integrations",
    "repositories",
    "projects",
  ]) {
    await owner`delete from ${owner(table)} where organization_id = ${org}`;
  }
  await owner`delete from organizations where id = ${org}`;
  await owner.end({ timeout: 5 });
  await listener.end({ timeout: 5 });
  await ownerDb.sql.end({ timeout: 5 });
  await app.sql.end({ timeout: 5 });
});

interface EventInput {
  type?: string;
  externalId: string;
  payload: Record<string, unknown>;
  integrationId?: string | null;
  sourceType?: string;
  sequence?: number | null;
  occurredAt?: string;
  schemaVersion?: number;
}

/** Stores one event as intake would and returns it. */
async function store(input: EventInput): Promise<ProjectEvent> {
  const integrationId = input.integrationId === undefined ? integration : input.integrationId;
  const event: NewProjectEvent = {
    organizationId: org,
    projectId: project,
    repositoryId: integrationId === overridden ? otherRepository : integrationId ? repository : null,
    integrationId,
    eventType: input.type ?? "task.created",
    schemaVersion: input.schemaVersion ?? 1,
    sourceType: input.sourceType ?? "repository_adapter",
    sourceName: "markdown",
    entityType: "task",
    entityExternalId: input.externalId,
    externalEventId: integrationId ? randomUUID() : undefined,
    occurredAt: new Date(input.occurredAt ?? new Date().toISOString()),
    sequence: input.sequence ?? null,
    payload: input.payload,
    rawText: JSON.stringify(input.payload),
  };
  const { stored } = await withTenant(app.db, tenant, (tx) => recordEvents(tx, [event]));
  const [row] = stored;
  if (!row) throw new Error("event not stored");
  return row;
}

const apply = (event: ProjectEvent) => withTenant(app.db, tenant, (tx) => processEvent(tx, event));

const canonical = (externalId: string, overrides: Record<string, unknown> = {}) => ({
  external_id: externalId,
  title: `Task ${externalId}`,
  description: "From the backlog",
  status: "todo",
  original_status: "Todo",
  priority: "medium",
  labels: ["api"],
  assignee: { external_id: "octocat" },
  source: { type: "markdown", path: "docs/BACKLOG.md", reference: `docs/BACKLOG.md#${externalId}` },
  relationships: { requirement_ids: [], parent_task_id: "EPIC-1" },
  updated_at: "2026-12-20T10:00:00Z",
  ...overrides,
});

const tasksOf = (externalId: string) =>
  owner<
    Record<string, unknown>[]
  >`select * from tasks where organization_id = ${org} and external_id = ${externalId}`;
const versionsOf = (taskId: unknown) =>
  owner<{ version: number; changed_fields: string[]; event_id: string | null; status: string }[]>`
    select version, changed_fields, event_id, status from task_versions where task_id = ${taskId as string} order by version`;
const syncResultsOf = (eventId: string) =>
  owner<
    { result: string; reason: string | null }[]
  >`select result, reason from sync_results where event_id = ${eventId}`;

/** Notifications are delivered asynchronously after commit. */
async function noticesFor(taskId: unknown, count: number): Promise<ProjectChangeNotice[]> {
  for (let i = 0; i < 50; i++) {
    const found = notices.filter((n) => n.entity_id === taskId);
    if (found.length >= count) return found;
    await new Promise((r) => setTimeout(r, 20));
  }
  return notices.filter((n) => n.entity_id === taskId);
}

describe("task events from an adapter", () => {
  it("task.created creates the canonical task with its source reference and version 1", async () => {
    const event = await store({ externalId: "T-1", payload: canonical("T-1"), sequence: 1 });
    expect(await apply(event)).toEqual({ result: "applied", reason: null });

    const [task] = await tasksOf("T-1");
    expect(task).toMatchObject({
      integration_id: integration,
      source_type: "repository_adapter",
      title: "Task T-1",
      status: "todo",
      original_status: "Todo",
      priority: "medium",
      labels: ["api"],
      assignee_external_id: "octocat",
      parent_external_id: "EPIC-1",
      source_path: "docs/BACKLOG.md",
      source_reference: "docs/BACKLOG.md#T-1",
      source_updated_at: new Date("2026-12-20T10:00:00Z"),
    });
    const versions = await versionsOf(task?.id);
    expect(versions).toEqual([expect.objectContaining({ version: 1, event_id: event.id })]);
    expect(await syncResultsOf(event.id)).toEqual([{ result: "applied", reason: null }]);
    expect(await noticesFor(task?.id, 1)).toEqual([
      expect.objectContaining({
        type: "task.changed",
        entity_type: "task",
        change: "created",
        project_id: project,
      }),
    ]);
  });

  it("task.updated applies the changed fields and writes the next version", async () => {
    const event = await store({
      type: "task.updated",
      externalId: "T-1",
      payload: { status: "in_progress", original_status: "Doing", updated_at: "2026-12-20T11:00:00Z" },
      sequence: 2,
    });
    expect(await apply(event)).toEqual({ result: "applied", reason: null });

    const [task] = await tasksOf("T-1");
    expect(task).toMatchObject({ status: "in_progress", original_status: "Doing", title: "Task T-1" });
    expect(task?.source_updated_at).toEqual(new Date("2026-12-20T11:00:00Z"));
    const versions = await versionsOf(task?.id);
    expect(versions.at(-1)).toMatchObject({
      version: 2,
      status: "in_progress",
      event_id: event.id,
      changed_fields: expect.arrayContaining(["status", "originalStatus", "sourceUpdatedAt"]),
    });
    expect(await noticesFor(task?.id, 2)).toContainEqual(expect.objectContaining({ change: "updated" }));
  });

  it("skips an update for a task the source never created", async () => {
    const event = await store({ type: "task.updated", externalId: "T-404", payload: { status: "done" } });
    expect(await apply(event)).toEqual({ result: "skipped", reason: "unknown_task" });
    expect(await tasksOf("T-404")).toHaveLength(0);
  });

  it("task.deleted cancels the task and keeps its history (OQ-114)", async () => {
    await apply(await store({ externalId: "T-DEL", payload: canonical("T-DEL"), sequence: 1 }));
    const event = await store({ type: "task.deleted", externalId: "T-DEL", payload: {}, sequence: 2 });
    expect(await apply(event)).toEqual({ result: "applied", reason: null });

    const [task] = await tasksOf("T-DEL");
    expect(task?.status).toBe("cancelled");
    expect((await versionsOf(task?.id)).map((v) => v.status)).toEqual(["todo", "cancelled"]);
    expect(await noticesFor(task?.id, 2)).toContainEqual(expect.objectContaining({ change: "deleted" }));
  });
});

describe("duplicates and replays (AC-6)", () => {
  it("processing the same event again changes nothing and keeps one sync result", async () => {
    const event = await store({ externalId: "T-DUP", payload: canonical("T-DUP"), sequence: 1 });
    await apply(event);
    expect(await apply(event)).toEqual({ result: "applied", reason: null });

    const tasks = await tasksOf("T-DUP");
    expect(tasks).toHaveLength(1);
    expect(await versionsOf(tasks[0]?.id)).toHaveLength(1);
    expect(await syncResultsOf(event.id)).toHaveLength(1);
  });

  it("a resent event under a new id adds no task and no version", async () => {
    const payload = canonical("T-RESENT");
    await apply(await store({ externalId: "T-RESENT", payload, sequence: 1 }));
    const resent = await store({ externalId: "T-RESENT", payload, sequence: 1 });
    expect(await apply(resent)).toEqual({ result: "skipped", reason: "unchanged" });

    const tasks = await tasksOf("T-RESENT");
    expect(tasks).toHaveLength(1);
    expect(await versionsOf(tasks[0]?.id)).toHaveLength(1);
  });
});

describe("ordering per field (BR-005, OQ-112)", () => {
  it("skips an older change to a field and still applies an older change to another field", async () => {
    await apply(await store({ externalId: "T-ORD", payload: canonical("T-ORD"), sequence: 1 }));
    await apply(
      await store({ type: "task.updated", externalId: "T-ORD", payload: { status: "done" }, sequence: 5 }),
    );

    const late = await store({
      type: "task.updated",
      externalId: "T-ORD",
      payload: { status: "in_progress", title: "Renamed" },
      sequence: 3,
    });
    expect(await apply(late)).toEqual({ result: "applied", reason: null });

    const [task] = await tasksOf("T-ORD");
    expect(task).toMatchObject({ status: "done", title: "Renamed" });
  });
});

describe("conflicts (BR-006, OQ-111)", () => {
  it("records a field the source does not own for review and keeps the stored value", async () => {
    const created = await store({
      integrationId: overridden,
      externalId: "T-CONF",
      payload: canonical("T-CONF"),
      sequence: 1,
    });
    await apply(created);
    const event = await store({
      integrationId: overridden,
      type: "task.updated",
      externalId: "T-CONF",
      payload: { priority: "urgent", status: "in_review" },
      sequence: 2,
    });
    expect(await apply(event)).toEqual({ result: "conflict", reason: "not_owner" });
    // Replaying the conflict adds no second review row.
    await owner`update sync_results set result = 'failed', reason = 'x' where event_id = ${event.id}`;
    await apply(event);

    const [task] = await tasksOf("T-CONF");
    expect(task).toMatchObject({ priority: "medium", status: "in_review" });
    const conflicts = await withTenant(app.db, tenant, (tx) => listConflicts(tx, project));
    expect(conflicts.filter((c) => c.eventId === event.id)).toEqual([
      expect.objectContaining({
        entityType: "task",
        entityExternalId: "T-CONF",
        entityId: task?.id,
        field: "priority",
        reason: "not_owner",
        owner: "platform",
        incoming: "urgent",
        current: "medium",
        resolvedAt: null,
      }),
    ]);
  });

  it("records the same position with a different value as a conflict", async () => {
    await apply(await store({ externalId: "T-SAME", payload: canonical("T-SAME"), sequence: 1 }));
    await apply(
      await store({ type: "task.updated", externalId: "T-SAME", payload: { status: "done" }, sequence: 4 }),
    );
    const twin = await store({
      type: "task.updated",
      externalId: "T-SAME",
      payload: { status: "blocked" },
      sequence: 4,
    });
    expect(await apply(twin)).toEqual({ result: "conflict", reason: "same_order" });
    expect((await tasksOf("T-SAME"))[0]?.status).toBe("done");
  });
});

describe("one sync result per event (FR-9.9)", () => {
  it("records an event type without a processor as skipped", async () => {
    const event = await store({
      type: "progress.published",
      externalId: "T-1",
      payload: { summary: "Halfway" },
      sourceType: "agent",
    });
    expect(await apply(event)).toEqual({ result: "skipped", reason: "unsupported_event_type" });
    expect(await syncResultsOf(event.id)).toEqual([{ result: "skipped", reason: "unsupported_event_type" }]);
  });

  it("records a payload dropped by retention as skipped", async () => {
    const event = await store({ externalId: "T-RET", payload: canonical("T-RET") });
    await owner`update project_events set payload = null where id = ${event.id}`;
    expect(await apply({ ...event, payload: null })).toEqual({
      result: "skipped",
      reason: "payload_dropped",
    });
  });

  it("records an unsupported schema version as skipped", async () => {
    const event = await store({ externalId: "T-V9", payload: canonical("T-V9"), schemaVersion: 9 });
    expect(await apply(event)).toEqual({ result: "skipped", reason: "unsupported_schema_version" });
  });
});

describe("through the events queue", () => {
  const QUEUE = `t051-${randomUUID()}`;
  const connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
  const queue = createQueue(QUEUE, connection);
  let failing = true;
  const handler: JobHandler = async (ctx) => {
    if (failing) throw new Error("database briefly unavailable");
    return handleEventJob(ctx as Parameters<typeof handleEventJob>[0]);
  };
  const worker = startQueueWorker({ db: app.db, connection, queue: QUEUE, handler, log: () => {} });

  afterAll(async () => {
    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
    connection.disconnect();
  });

  function settled(jobId: string): Promise<"completed" | "failed"> {
    return new Promise((resolve) => {
      const done = (state: "completed" | "failed") => (job?: { id?: string }) => {
        if (job?.id !== jobId) return;
        worker.off("completed", onCompleted);
        worker.off("failed", onFailed);
        resolve(state);
      };
      const onCompleted = done("completed");
      const onFailed = done("failed");
      worker.on("completed", onCompleted);
      worker.on("failed", onFailed);
    });
  }

  it("a failed run records `failed`, and its replay replaces it with the outcome (one row)", async () => {
    await worker.waitUntilReady();
    const event = await store({ externalId: "T-Q", payload: canonical("T-Q"), sequence: 1 });
    const jobId = randomUUID();
    const outcome = settled(jobId);
    await queue.add(
      "event",
      { organization_id: org, project_id: project, event_id: event.id },
      { jobId, attempts: 1 },
    );
    expect(await outcome).toBe("failed");
    expect(await syncResultsOf(event.id)).toEqual([
      { result: "failed", reason: "Error: database briefly unavailable" },
    ]);

    failing = false;
    const replayed = new Promise<void>((resolve) => {
      worker.on("completed", (job) => {
        if (job.data.event_id === event.id) resolve();
      });
    });
    expect(await replayDeadLetters(ownerDb.db, () => queue, { organizationId: org })).toEqual({
      replayed: 1,
      skipped: 0,
    });
    await replayed;
    expect(await syncResultsOf(event.id)).toEqual([{ result: "applied", reason: null }]);
    expect(await tasksOf("T-Q")).toHaveLength(1);
  });

  it("refuses a job whose event is not the organization's", async () => {
    const jobId = randomUUID();
    const outcome = settled(jobId);
    await queue.add(
      "event",
      { organization_id: org, project_id: project, event_id: randomUUID() },
      { jobId, attempts: 3 },
    );
    expect(await outcome).toBe("failed");
  });
});
