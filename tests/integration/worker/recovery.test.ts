// Sync recovery (T-055, FR-3.20, AC-7, OQ-144) against real PostgreSQL and Redis (make test-integration). A worker
// killed in the middle of a batch (its Redis connection cut while a job's transaction is open) is replaced by a
// fresh one: the dead worker's job is taken back once its lock lapses, and every stored event is applied exactly
// once. Events stored while Redis was down at intake stay `pending_enqueue` (no `enqueued_at`) until the recovery
// pass hands them back to the queue; so do queued events whose job was lost, and initial syncs that never ran.
import { randomUUID } from "node:crypto";
import { createDatabase, type ProjectEvent, recordEvents, type TenantContext, withTenant } from "@pip/db";
import { handleEventJob } from "@pip/worker/processors";
import { createQueue, type JobHandler, startQueueWorker } from "@pip/worker/runtime";
import { runRecovery } from "@pip/worker/sync";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGitWorld, type GitWorld } from "../github/git-world.js";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:56379";
const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const app = createDatabase(postgres(TEST_APP_URL, { max: 4 }));

const org = randomUUID();
const project = randomUUID();
const repository = randomUUID();
const integration = randomUUID();
const tenant: TenantContext = { orgId: org, userId: null };
const redis = () => new Redis(REDIS_URL, { maxRetriesPerRequest: null });

beforeAll(async () => {
  await owner`insert into organizations (id, name, slug) values (${org}, 'recovery', ${`recovery-${org}`})`;
  await owner`insert into projects (id, organization_id, name) values (${project}, ${org}, 'recovery')`;
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
    values (${repository}, ${org}, ${project}, 'github', ${`acme/${repository}`}, 'https://github.com/acme/r', 'main')`;
  await owner`insert into repository_integrations (id, organization_id, project_id, repository_id, adapter_type,
      adapter_version, status)
    values (${integration}, ${org}, ${project}, ${repository}, 'markdown', '1.0.0', 'active')`;
});

afterAll(async () => {
  for (const table of [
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
  await app.sql.end({ timeout: 5 });
});

/** Stores `n` new tasks' `task.created` events as intake would (never enqueued). */
async function storeTasks(n: number, prefix: string): Promise<ProjectEvent[]> {
  const { stored } = await withTenant(app.db, tenant, (tx) =>
    recordEvents(
      tx,
      Array.from({ length: n }, (_, i) => {
        const id = `${prefix}-${i + 1}`;
        const payload = {
          external_id: id,
          title: `${prefix} ${i + 1}`,
          status: "todo",
          source: { type: "markdown", path: "BACKLOG.md", reference: `BACKLOG.md#${id}` },
          updated_at: "2026-12-25T10:00:00Z",
        };
        return {
          organizationId: org,
          projectId: project,
          repositoryId: repository,
          integrationId: integration,
          eventType: "task.created",
          schemaVersion: 1,
          sourceType: "repository_adapter",
          sourceName: "markdown",
          entityType: "task",
          entityExternalId: id,
          externalEventId: randomUUID(),
          occurredAt: new Date(),
          sequence: null,
          payload,
          rawText: JSON.stringify(payload),
        };
      }),
    ),
  );
  return stored;
}

const results = (ids: string[]) =>
  owner`select event_id, result, reason from sync_results where event_id in ${owner(ids)}`;

async function until(check: () => Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("timed out");
}

describe("worker killed mid-batch (AC-7, FR-3.20)", () => {
  it("a fresh worker takes the dead one's job back and every event is applied exactly once", async () => {
    const QUEUE = `t055-${randomUUID()}`;
    const producer = redis();
    const queue = createQueue(QUEUE, producer);
    const events = await storeTasks(6, "KILL");
    await queue.addBulk(
      events.map((e) => ({
        name: "event",
        data: { organization_id: org, project_id: project, event_id: e.id },
        opts: { jobId: e.id },
      })),
    );
    const stall = { lockDuration: 1_000, stalledInterval: 500, maxStalledCount: 1 };

    // Worker A dies while applying the third event: its writes are made, its transaction still open.
    const doomed = redis();
    let crash!: (err: Error) => void;
    const crashed = new Promise<never>((_, reject) => {
      crash = reject;
    });
    let reachedThird!: () => void;
    const third = new Promise<void>((resolve) => {
      reachedThird = resolve;
    });
    let seen = 0;
    const dying: JobHandler = async (ctx) => {
      const outcome = await handleEventJob(ctx as Parameters<typeof handleEventJob>[0]);
      seen += 1;
      if (seen === 3) {
        reachedThird();
        await crashed;
      }
      return outcome;
    };
    const workerA = startQueueWorker({
      db: app.db,
      connection: doomed,
      queue: QUEUE,
      handler: dying,
      stall,
      log: () => {},
    });
    workerA.on("error", () => {});
    await third;
    // The process is gone: no lock renewal, no completion, and its open transaction rolls back.
    doomed.disconnect();
    crash(new Error("worker process killed"));
    void workerA.close(true).catch(() => {});

    const applied = await results(events.map((e) => e.id));
    expect(applied).toHaveLength(2);

    // Worker B starts after the crash and finishes the batch, the taken-back job included.
    const fresh = redis();
    const workerB = startQueueWorker({
      db: app.db,
      connection: fresh,
      queue: QUEUE,
      handler: handleEventJob,
      stall,
      log: () => {},
    });
    try {
      await until(async () => (await results(events.map((e) => e.id))).length === 6);
      const rows = await results(events.map((e) => e.id));
      expect(rows.map((r) => [r.result, r.reason])).toEqual(Array(6).fill(["applied", null]));
      const tasks = await owner`select t.external_id, count(v.*)::int as versions from tasks t
        join task_versions v on v.task_id = t.id
        where t.organization_id = ${org} and t.external_id like 'KILL-%' group by t.external_id order by 1`;
      expect(tasks.map((t) => [t.external_id, t.versions])).toEqual(
        events.map((_, i) => [`KILL-${i + 1}`, 1]),
      );
    } finally {
      await workerB.close();
      await queue.obliterate({ force: true });
      await queue.close();
      fresh.disconnect();
      producer.disconnect();
    }
  });
});

describe("recovery pass (OQ-119, OQ-144)", () => {
  let world: GitWorld;
  let redisDown = true;
  const sync: { id: string; data: Record<string, unknown> }[] = [];

  beforeAll(async () => {
    world = await createGitWorld("recovery", { enqueueFails: () => redisDown });
  });
  afterAll(async () => {
    await world.close();
  });

  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
  const recover = (now: Date) =>
    runRecovery(
      app.db,
      {
        events: async (jobs) => {
          world.events.push(...jobs);
        },
        sync: async (jobs) => {
          sync.push(...jobs);
        },
      },
      { now, organizationIds: [world.org], log: () => {} },
    );
  const stored = () =>
    world.owner`select e.id, e.enqueued_at, r.result from project_events e
      left join sync_results r on r.event_id = e.id where e.organization_id = ${world.org} order by e.created_at, e.id`;

  it("events stored while Redis was down stay pending_enqueue, then are re-enqueued and applied once", async () => {
    const answer = await world.send("push");
    expect(answer).toMatchObject({ stored: 3 });
    expect(world.events).toHaveLength(0);
    expect((await stored()).every((e) => e.enqueued_at === null && e.result === null)).toBe(true);

    // Within the grace period intake may still enqueue them: nothing yet.
    expect((await recover(new Date())).events).toEqual({ pending_enqueue: 0, lost: 0 });

    redisDown = false;
    const report = await recover(later(2));
    expect(report.events).toEqual({ pending_enqueue: 3, lost: 0 });
    expect((await stored()).every((e) => e.enqueued_at !== null)).toBe(true);
    const outcomes = await world.drain();
    expect(outcomes.map((o) => o.result)).toEqual(["applied", "applied", "applied"]);

    // Processed: a later pass finds nothing, and the commits are stored once.
    expect((await recover(later(30))).events).toEqual({ pending_enqueue: 0, lost: 0 });
    const [commits] =
      await world.owner`select count(*)::int as n from commits where organization_id = ${world.org}`;
    expect(commits?.n).toBe(2);
  });

  it("a queued event whose job was lost is re-enqueued after 15 minutes, and applied once", async () => {
    await world.send("create.branch");
    const [event] = await world.owner`select id from project_events
      where organization_id = ${world.org} and event_type = 'git.branch_created'`;
    // The job Redis held is gone (flushed): the event stays queued with no result.
    world.events.splice(
      world.events.findIndex((j) => j.event_id === event?.id),
      1,
    );
    expect((await recover(later(5))).events).toEqual({ pending_enqueue: 0, lost: 0 });
    const report = await recover(later(20));
    expect(report.events).toEqual({ pending_enqueue: 0, lost: 1 });
    expect(world.events.at(-1)).toMatchObject({ event_id: event?.id, organization_id: world.org });
    expect((await world.drain()).map((o) => [o.event.eventType, o.result])).toEqual([
      ["git.branch_created", "applied"],
    ]);
    expect((await recover(later(40))).events).toEqual({ pending_enqueue: 0, lost: 0 });
  });

  it("an integration still pending with no run gets its initial sync again, once per hour", async () => {
    const repo = randomUUID();
    const pending = randomUUID();
    await world.owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
      values (${repo}, ${world.org}, ${world.project}, 'github', ${`acme/${repo}`}, 'https://github.com/acme/p', 'main')`;
    await world.owner`insert into repository_integrations (id, organization_id, project_id, repository_id, adapter_type,
        adapter_version, status, updated_at)
      values (${pending}, ${world.org}, ${world.project}, ${repo}, 'github', '1.0.0', 'pending', now() - interval '2 hours')`;
    const now = later(0);
    expect((await recover(now)).initial_syncs).toBe(1);
    expect((await recover(new Date(now.getTime() + 60_000))).initial_syncs).toBe(1);
    const ids = sync.filter((j) => j.data.integration_id === pending).map((j) => j.id);
    expect(ids).toHaveLength(2);
    // Same hour, same job id: the queue keeps one job.
    expect(new Set(ids).size).toBe(now.getUTCMinutes() === 59 ? 2 : 1);
    expect(sync.at(-1)?.data).toMatchObject({
      kind: "initial",
      integration_id: pending,
      project_id: world.project,
    });
  });
});
