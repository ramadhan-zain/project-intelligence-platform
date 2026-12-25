// Fault injection (T-105, AC-7, FR-9.11, FR-3.20, NFR-2) against real PostgreSQL, Redis and the GitHub mock: an
// initial sync of the sample repository runs as a BullMQ job of the `sync` handler, and in each scenario one
// dependency fails while the job is mid-sync: the GitHub mock stops answering, the worker's PostgreSQL connection
// drops, the worker's Redis connection drops, or the worker dies and another takes the job over. Each scenario
// ends with the same records as a fault-free run: nothing lost, nothing written twice. The fault is a TCP proxy
// in front of the dependency (./proxy.ts) that only the worker under test connects through.
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { connectGithubIntegration, createDatabase, type TenantContext, withTenant } from "@pip/db";
import { githubReaderFactory } from "@pip/worker/providers/github";
import { createQueue, startQueueWorker } from "@pip/worker/runtime";
import { createSyncJobHandler, recordFailedSync, type SyncJobData } from "@pip/worker/sync";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGithubMock, type MockRepository } from "../../../tools/github_mock/src/server.js";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";
import { type FaultProxy, startProxy, targetOf } from "./proxy.js";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:56379";
const fixtures = fileURLToPath(new URL("../../fixtures/repos/repo-a", import.meta.url));
const SCENARIOS = ["baseline", "github", "postgres", "redis", "worker"] as const;
type Scenario = (typeof SCENARIOS)[number];

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const direct = createDatabase(postgres(TEST_APP_URL, { max: 2, onnotice: () => {} }));
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const silent = () => {};

const fullName = (s: Scenario, run: string) => `pip-fault-${run}/${s}`;
const RUN = randomUUID().slice(0, 8);
const mockRepos: Record<string, MockRepository> = Object.fromEntries(
  SCENARIOS.map((s, i) => [fullName(s, RUN), { folder: fixtures, id: 720001 + i }]),
);
const mock = createGithubMock(mockRepos);

interface World {
  org: string;
  integrationId: string;
}
const worlds = {} as Record<Scenario, World>;
let github: FaultProxy;
let githubUrl: string;
const closers: (() => Promise<unknown>)[] = [];

/** A database handle whose every connection goes through `proxy`. */
function dbThrough(proxy: FaultProxy) {
  const sql = postgres(proxy.through(TEST_APP_URL), { max: 2, onnotice: () => {}, connect_timeout: 2 });
  closers.push(() => sql.end({ timeout: 1 }).catch(() => {}));
  return createDatabase(sql).db;
}

/** A Redis connection through `proxy`, retrying fast while it is cut. */
function redisThrough(proxy: FaultProxy) {
  const connection = new Redis(proxy.through(REDIS_URL), {
    maxRetriesPerRequest: null,
    retryStrategy: () => 100,
  });
  connection.on("error", () => {});
  closers.push(async () => connection.disconnect());
  return connection;
}

/** Fetch to the GitHub mock that calls `onRequest(n)` before the n-th request (1-based). */
function fetchWith(onRequest: (n: number) => void): typeof fetch {
  let n = 0;
  return async (input, init) => {
    n += 1;
    onRequest(n);
    return fetch(input, init);
  };
}

interface WorkerOptions {
  db?: ReturnType<typeof dbThrough>;
  connection?: Redis;
  onRequest?: (n: number) => void;
}

function worker(queue: string, options: WorkerOptions = {}) {
  const w = startQueueWorker<SyncJobData>({
    db: options.db ?? direct.db,
    connection: options.connection ?? redis,
    queue,
    log: silent,
    handler: createSyncJobHandler(
      githubReaderFactory({ apiUrl: githubUrl, fetch: fetchWith(options.onRequest ?? (() => {})) }),
      silent,
    ),
    onDeadLetter: recordFailedSync,
    stall: { lockDuration: 1_500, stalledInterval: 500, maxStalledCount: 3 },
  });
  w.on("error", () => {});
  closers.push(() => w.close(true).catch(() => {}));
  return w;
}

/** Queues the scenario's initial sync with fast retries, and waits for its final state. */
async function runSync(s: Scenario, queueName: string, timeoutMs = 25_000) {
  const queue = createQueue(queueName, redis);
  closers.push(() => queue.close());
  const { org, integrationId } = worlds[s];
  const job = await queue.add(
    "sync",
    { organization_id: org, kind: "initial", integration_id: integrationId },
    { attempts: 8, backoff: { type: "fixed", delay: 300 } },
  );
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const current = await queue.getJob(job.id as string);
    const state = await current?.getState();
    if (state === "completed" || state === "failed") {
      return { state, attemptsMade: current?.attemptsMade ?? 0, reason: current?.failedReason };
    }
    if (Date.now() > deadline) throw new Error(`sync of ${s} still ${state} after ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** The records a sync leaves, without ids, times or the organization: what must equal across scenarios. */
async function records(s: Scenario) {
  const id = worlds[s].integrationId;
  const tasks = await owner`select external_id, title, type, status, original_status, priority, description,
      labels, source_path, source_reference, source_version, version,
      (select count(*)::int from task_versions v where v.task_id = t.id) as versions
    from tasks t where integration_id = ${id} order by external_id`;
  const documents = await owner`select external_id, title, type, origin, content, source_path, source_commit,
      version, (select count(*)::int from document_versions v where v.document_id = d.id) as versions
    from documents d where integration_id = ${id} order by external_id`;
  const decisions = await owner`select external_id, title, decision, context, consequences, source_path,
      source_commit, source_removed_at
    from technical_decisions where integration_id = ${id} order by external_id`;
  const events = await owner`select event_type, entity_type, entity_external_id, count(*)::int as n
    from project_events where integration_id = ${id}
    group by 1, 2, 3 order by 1, 2, 3`;
  const [integration] = await owner`select i.status, (select r.commit_sha from sync_runs r
      where r.integration_id = i.id and r.result = 'succeeded' order by r.finished_at desc limit 1) as synced_commit
    from repository_integrations i where i.id = ${id}`;
  return { tasks, documents, decisions, events, integration };
}

const finalRun = async (s: Scenario) =>
  (
    await owner`select kind, result from sync_runs where integration_id = ${worlds[s].integrationId}
      order by finished_at desc limit 1`
  )[0];

beforeAll(async () => {
  const mockUrl = await mock.listen(0);
  github = await startProxy(targetOf(mockUrl));
  githubUrl = github.through(mockUrl).replace(/\/$/, "");
  for (const [i, s] of SCENARIOS.entries()) {
    const org = randomUUID();
    const project = randomUUID();
    const repo = randomUUID();
    await owner`insert into organizations (id, name, slug) values (${org}, ${`fault ${s}`}, ${`fault-${s}-${org}`})`;
    await owner`insert into projects (id, organization_id, name) values (${project}, ${org}, ${s})`;
    await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
      values (${repo}, ${org}, ${project}, 'github', ${fullName(s, RUN)},
        ${`https://github.com/${fullName(s, RUN)}`}, 'main')`;
    const tenant: TenantContext = { orgId: org, userId: null };
    const connected = await withTenant(direct.db, tenant, (tx) =>
      connectGithubIntegration(
        tx,
        { projectId: project, repositoryId: repo },
        { installationId: 920001 + i, githubRepositoryId: 720001 + i, account: `pip-fault-${RUN}` },
      ),
    );
    worlds[s] = { org, integrationId: connected.integrationId };
  }
});

afterAll(async () => {
  github?.restore();
  for (const close of closers.reverse()) await close();
  await github?.close();
  await mock.close();
  const orgs = Object.values(worlds).map((w) => w.org);
  for (const table of [
    "context_cache",
    "dead_letter_events",
    "sync_runs",
    "pull_request_status_history",
    "pull_requests",
    "commits",
    "branches",
    "technical_decisions",
    "document_versions",
    "documents",
    "sync_conflicts",
    "task_versions",
    "tasks",
    "sync_results",
    "project_events",
    "repository_integrations",
    "repositories",
    "audit_log",
    "projects",
    "context_versions",
  ]) {
    await owner`delete from ${owner(table)} where organization_id = any(${orgs})`;
  }
  await owner`delete from organizations where id = any(${orgs})`;
  redis.disconnect();
  await owner.end({ timeout: 5 });
  await direct.sql.end({ timeout: 5 });
});

describe("a fault mid-sync ends with the records of a fault-free run (AC-7)", () => {
  let baseline: Awaited<ReturnType<typeof records>>;

  it("fault-free: the initial sync completes on the first attempt", async () => {
    worker(`t105-baseline-${RUN}`);
    const outcome = await runSync("baseline", `t105-baseline-${RUN}`);
    expect(outcome).toMatchObject({ state: "completed", attemptsMade: 1 });
    baseline = await records("baseline");
    expect(baseline.tasks.length).toBeGreaterThan(0);
    expect(baseline.documents.length).toBeGreaterThan(0);
    expect(baseline.integration?.synced_commit).toBeTruthy();
  });

  it("the GitHub mock stops answering mid-sync: the job fails, is retried, and completes once it is back", async () => {
    const queue = `t105-github-${RUN}`;
    let faulted = false;
    worker(queue, {
      onRequest: (n) => {
        if (n === 3 && !faulted) {
          faulted = true;
          github.cut();
          setTimeout(() => github.restore(), 1_000);
        }
      },
    });
    const outcome = await runSync("github", queue);
    expect(faulted).toBe(true);
    expect(outcome.state).toBe("completed");
    expect(outcome.attemptsMade).toBeGreaterThan(1);
    expect(await records("github")).toEqual(baseline);
    expect(await finalRun("github")).toEqual({ kind: "initial", result: "succeeded" });
  });

  it("the worker's PostgreSQL connection drops mid-sync: the transaction rolls back and the retry completes", async () => {
    const queue = `t105-postgres-${RUN}`;
    const pg = await startProxy(targetOf(TEST_APP_URL));
    closers.push(() => pg.close());
    let faulted = false;
    worker(queue, {
      db: dbThrough(pg),
      onRequest: (n) => {
        if (n === 4 && !faulted) {
          faulted = true;
          pg.cut();
          setTimeout(() => pg.restore(), 1_000);
        }
      },
    });
    const outcome = await runSync("postgres", queue);
    expect(faulted).toBe(true);
    expect(outcome.state).toBe("completed");
    expect(outcome.attemptsMade).toBeGreaterThan(1);
    expect(await records("postgres")).toEqual(baseline);
  });

  it("the worker's Redis connection drops mid-sync: the job completes once, or is taken back and completes again with the same records", async () => {
    const queue = `t105-redis-${RUN}`;
    const proxy = await startProxy(targetOf(REDIS_URL));
    closers.push(() => proxy.close());
    let faulted = false;
    worker(queue, {
      connection: redisThrough(proxy),
      onRequest: (n) => {
        if (n === 3 && !faulted) {
          faulted = true;
          proxy.cut();
          // Longer than the job lock: the lock lapses and the job is taken back as stalled.
          setTimeout(() => proxy.restore(), 2_500);
        }
      },
    });
    const outcome = await runSync("redis", queue);
    expect(faulted).toBe(true);
    expect(outcome.state).toBe("completed");
    expect(await records("redis")).toEqual(baseline);
  });

  it("the worker dies mid-sync: another worker takes the stalled job over and completes it", async () => {
    const queue = `t105-worker-${RUN}`;
    const pg = await startProxy(targetOf(TEST_APP_URL));
    const link = await startProxy(targetOf(REDIS_URL));
    closers.push(
      () => pg.close(),
      () => link.close(),
    );
    let killedAt = 0;
    // The first worker: everything it holds goes through proxies, and dying cuts them for good.
    worker(queue, {
      db: dbThrough(pg),
      connection: redisThrough(link),
      onRequest: (n) => {
        if (n === 3 && !killedAt) {
          killedAt = Date.now();
          pg.cut();
          link.cut();
        }
      },
    });
    const queued = runSync("worker", queue);
    // A second worker starts once the first one died, as a restarted container would.
    while (!killedAt) await new Promise((resolve) => setTimeout(resolve, 50));
    worker(queue);
    const outcome = await queued;
    expect(outcome.state).toBe("completed");
    expect(await records("worker")).toEqual(baseline);
    expect(await finalRun("worker")).toEqual({ kind: "initial", result: "succeeded" });
  });
});
