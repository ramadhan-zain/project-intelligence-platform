// Worker runtime (T-050, FR-9.11, FR-9.12, NFR-10) against real Redis and PostgreSQL (make test-integration):
// tenant-scoped jobs, refusal without an organization, retries into a dead letter, replay, and permission
// checks through the API's evaluator. Each run uses its own queue name, so runs never share jobs.
import { randomUUID } from "node:crypto";
import { createDatabase, deadLetterEvents } from "@pip/db";
import { ACTIONS, type Actor, can, PROJECT_ROLES, type Resource } from "@pip/domain";
import {
  authorize,
  createQueue,
  JobForbiddenError,
  type JobHandler,
  JobRefusedError,
  replayDeadLetters,
  startQueueWorker,
} from "@pip/worker/runtime";
import { eq, sql } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:56379";

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const ownerDb = createDatabase(postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} })).db;
const app = createDatabase(postgres(TEST_APP_URL, { max: 2 }));
const connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });

const QUEUE = `t050-${randomUUID()}`;
const queue = createQueue(QUEUE, connection);
const silent = () => {};

const org = randomUUID();
const project = randomUUID();
const user = randomUUID();

/** What the handler of the current test does; set per test. */
let handle: JobHandler = async () => undefined;
const calls: string[] = [];

const worker = startQueueWorker({
  db: app.db,
  connection,
  queue: QUEUE,
  log: silent,
  handler: async (ctx) => {
    calls.push(String(ctx.job.id));
    return handle(ctx);
  },
});

interface Outcome {
  state: "completed" | "failed";
  value?: unknown;
  error?: Error;
  attemptsMade: number;
}

/** Waits for the job's final outcome: completed, or failed with no retry left. */
function settle(jobId: string): Promise<Outcome> {
  return new Promise((resolve) => {
    const onCompleted = (job: { id?: string; attemptsMade: number }, value: unknown) => {
      if (job.id !== jobId) return;
      off();
      resolve({ state: "completed", value, attemptsMade: job.attemptsMade });
    };
    const onFailed = (
      job: { id?: string; attemptsMade: number; opts: { attempts?: number } } | undefined,
      error: Error,
    ) => {
      if (!job || job.id !== jobId) return;
      const unrecoverable = error instanceof JobRefusedError || error instanceof JobForbiddenError;
      if (!unrecoverable && job.attemptsMade < (job.opts.attempts ?? 1)) return;
      off();
      resolve({ state: "failed", error, attemptsMade: job.attemptsMade });
    };
    const off = () => {
      worker.off("completed", onCompleted);
      worker.off("failed", onFailed);
    };
    worker.on("completed", onCompleted);
    worker.on("failed", onFailed);
  });
}

async function run(data: Record<string, unknown>, opts: { attempts?: number } = {}) {
  const jobId = randomUUID();
  const outcome = settle(jobId);
  await queue.add(
    "test.job",
    { ...data, job: jobId },
    {
      jobId,
      attempts: opts.attempts ?? 1,
      backoff: { type: "exponential", delay: 5 },
    },
  );
  return { jobId, outcome: await outcome };
}

const deadLettersOf = (jobId: string) =>
  owner<
    { id: string; error: string; attempts: number; project_id: string | null; replayed_at: Date | null }[]
  >`
    select id, error, attempts, project_id, replayed_at from dead_letter_events
    where queue = ${QUEUE} and job_data->>'job' = ${jobId}`;

/** Leaves no dead letter of this run pending, so the next replay sees only its own. */
const markAllReplayed = () =>
  owner`update dead_letter_events set replayed_at = now() where queue = ${QUEUE} and replayed_at is null`;

beforeAll(async () => {
  await owner`insert into organizations (id, name, slug) values (${org}, 'worker', ${`worker-${org}`})`;
  await owner`insert into projects (id, organization_id, name) values (${project}, ${org}, 'worker')`;
  await worker.waitUntilReady();
});

afterAll(async () => {
  await worker.close();
  await queue.obliterate({ force: true });
  await queue.close();
  connection.disconnect();
  await owner`delete from dead_letter_events where organization_id = ${org}`;
  await owner`delete from projects where organization_id = ${org}`;
  await owner`delete from organizations where id = ${org}`;
  await owner.end({ timeout: 5 });
  await app.sql.end({ timeout: 5 });
});

describe("tenant scope", () => {
  it("runs the handler inside withTenant for the job's organization", async () => {
    handle = async ({ tx, tenant }) => {
      const [row] = await tx.execute<{ org: string; user: string | null }>(
        sql`select app.current_org_id()::text as org, app.current_user_id()::text as "user"`,
      );
      return { row, tenant };
    };
    const { outcome } = await run({ organization_id: org, user_id: user });
    expect(outcome.state).toBe("completed");
    expect(outcome.value).toEqual({ row: { org, user }, tenant: { orgId: org, userId: user } });
  });

  it("refuses a job without organization_id: handler never runs, no retry, no dead letter", async () => {
    for (const data of [{}, { organization_id: "not-a-uuid" }, { organization_id: org, user_id: 42 }]) {
      const jobId = randomUUID();
      const outcome = settle(jobId);
      await queue.add("test.job", { ...data, job: jobId }, { jobId, attempts: 3 });
      const result = await outcome;
      expect(result.state).toBe("failed");
      expect(result.error).toBeInstanceOf(JobRefusedError);
      expect(result.attemptsMade).toBe(1);
      expect(calls).not.toContain(jobId);
      expect(await deadLettersOf(jobId)).toHaveLength(0);
    }
  });
});

describe("retries and dead letters", () => {
  it("retries with backoff, dead-letters the last failure, and replay re-enqueues it", async () => {
    let fail = true;
    handle = async ({ job }) => {
      if (fail) throw new Error(`boom ${job.attemptsMade + 1}`);
      return "replayed";
    };
    const { jobId, outcome } = await run({ organization_id: org, project_id: project }, { attempts: 3 });
    expect(outcome.state).toBe("failed");
    expect(outcome.attemptsMade).toBe(3);
    expect(calls.filter((c) => c === jobId)).toHaveLength(3);

    const [letter, ...rest] = await deadLettersOf(jobId);
    expect(rest).toHaveLength(0);
    expect(letter).toMatchObject({ attempts: 3, project_id: project, replayed_at: null });
    expect(letter?.error).toContain("boom 3");

    // The app role sees the dead letter only in its organization's scope.
    const scoped = await app.withTenant({ orgId: org }, (tx) =>
      tx.select().from(deadLetterEvents).where(eq(deadLetterEvents.queue, QUEUE)),
    );
    expect(scoped.map((d) => d.id)).toContain(letter?.id);
    const other = await app.withTenant({ orgId: randomUUID() }, (tx) =>
      tx.select().from(deadLetterEvents).where(eq(deadLetterEvents.queue, QUEUE)),
    );
    expect(other).toHaveLength(0);

    fail = false;
    const replayId = `replay-${letter?.id}`;
    const replayed = settle(replayId);
    const result = await replayDeadLetters(ownerDb, (name) => (name === QUEUE ? queue : undefined), {
      organizationId: org,
    });
    expect(result).toEqual({ replayed: 1, skipped: 0 });
    expect(await replayed).toMatchObject({ state: "completed", value: "replayed" });
    expect((await deadLettersOf(jobId))[0]?.replayed_at).toBeInstanceOf(Date);

    // A second run finds nothing left to replay.
    expect(await replayDeadLetters(ownerDb, () => queue, { organizationId: org })).toEqual({
      replayed: 0,
      skipped: 0,
    });
  });

  it("keeps a dead letter whose project does not exist, without the reference", async () => {
    handle = async () => {
      throw new Error("no such project");
    };
    const { jobId } = await run({ organization_id: org, project_id: randomUUID() });
    const [letter] = await deadLettersOf(jobId);
    expect(letter).toMatchObject({ attempts: 1, project_id: null });
  });

  it("skips dead letters of a queue the replay does not know", async () => {
    handle = async () => {
      throw new Error("unknown queue");
    };
    await markAllReplayed();
    const { jobId } = await run({ organization_id: org });
    expect(await replayDeadLetters(ownerDb, () => undefined, { organizationId: org, queue: QUEUE })).toEqual({
      replayed: 0,
      skipped: 1,
    });
    expect((await deadLettersOf(jobId))[0]?.replayed_at).toBeNull();
    await markAllReplayed();
  });
});

describe("permissions", () => {
  const resource: Resource = { organizationId: org, projectId: project, projectVisibility: "members" };
  const actorWith = (role: (typeof PROJECT_ROLES)[number]): Actor => ({
    userId: user,
    organizations: [{ organizationId: org, role: "member", status: "active" }],
    projects: [{ projectId: project, role }],
    shares: [],
  });

  it("answers exactly as the API's evaluator for every action and project role", () => {
    for (const role of PROJECT_ROLES) {
      for (const action of ACTIONS) {
        const target: Resource = {
          ...resource,
          document: { visibility: "project", createdBy: null },
          approvalTarget: "requirement",
        };
        const allowed = can(actorWith(role), action, target);
        const check = () => authorize(actorWith(role), action, target);
        if (allowed) expect(check).not.toThrow();
        else expect(check).toThrow(JobForbiddenError);
      }
    }
  });

  it("refuses a forbidden job without retrying and dead-letters it", async () => {
    handle = async (ctx) => {
      ctx.authorize(actorWith("viewer"), "task.write", resource);
      return "written";
    };
    const { jobId, outcome } = await run({ organization_id: org, project_id: project }, { attempts: 3 });
    expect(outcome.state).toBe("failed");
    expect(outcome.error).toBeInstanceOf(JobForbiddenError);
    expect(calls.filter((c) => c === jobId)).toHaveLength(1);
    const [letter] = await deadLettersOf(jobId);
    expect(letter?.error).toContain("job forbidden: task.write");
    await markAllReplayed();

    handle = async (ctx) => {
      ctx.authorize(actorWith("developer"), "task.write", resource);
      return "written";
    };
    const allowed = await run({ organization_id: org, project_id: project });
    expect(allowed.outcome).toMatchObject({ state: "completed", value: "written" });
  });
});
