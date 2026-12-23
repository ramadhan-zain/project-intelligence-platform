// Full resync request and integration health (T-054, FR-3.17–FR-3.19; OQ-130–OQ-134) against real PostgreSQL:
// project managers start a full resync of a repository (one queued job per integration that is not paused, audited
// with it) and read each integration's health, adapter version, latest runs and diagnostics; others are refused.
import { randomBytes, randomUUID } from "node:crypto";
import { type AuthConfig, buildServer, CaptureMailer, type EnqueueSync, type SyncJob } from "@pip/api/server";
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

let queued: { id: string; data: SyncJob }[] = [];
let queueDown = false;
const enqueueSync: EnqueueSync = async (jobs) => {
  if (queueDown) throw new Error("connection refused");
  queued.push(...jobs);
};

let app: FastifyInstance;
let noQueue: FastifyInstance;

beforeAll(async () => {
  await owner`delete from auth_rate_limits`;
  const auth = { db, config, mailer: new CaptureMailer({ log: () => {} }) };
  app = buildServer({ checks: {}, auth, enqueueSync });
  noQueue = buildServer({ checks: {}, auth });
});

afterAll(async () => {
  await app.close();
  await noQueue.close();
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
    orgId: body.memberships[0].organization.id,
    cookie: sessionCookie(res) as string,
  };
}

function call(method: "GET" | "POST", url: string, cookie?: string, payload?: object, server = app) {
  return server.inject({
    method,
    url,
    ...(cookie ? { cookies: { pip_session: cookie } } : {}),
    ...(payload ? { payload } : {}),
  });
}

/** An organization with a `members` project and a repository: manager, developer, a plain member outside the
 * project, and a stranger from another organization. */
async function world() {
  const o = await signUp("Olive Owner", `Team ${randomUUID().slice(0, 8)}`);
  const orgId = o.orgId;
  const [m, mgr, dev, stranger] = await Promise.all([
    signUp("Max Member"),
    signUp("Mia Manager"),
    signUp("Dev Developer"),
    signUp("Sam Stranger"),
  ]);
  for (const who of [m, mgr, dev]) {
    await owner`insert into organization_members (organization_id, user_id, role, status)
      values (${orgId}, ${who.userId}, 'member', 'active')`;
  }
  const created = await call("POST", "/api/projects", o.cookie, {
    organization_id: orgId,
    name: "Apollo",
    visibility: "members",
  });
  expect(created.statusCode).toBe(201);
  const projectId: string = created.json().id;
  for (const [who, role] of [
    [mgr, "manager"],
    [dev, "developer"],
  ] as const) {
    await owner`insert into project_members (organization_id, project_id, user_id, role)
      values (${orgId}, ${projectId}, ${who.userId}, ${role})`;
  }
  const repo = await call("POST", `/api/projects/${projectId}/repositories`, mgr.cookie, {
    provider: "github",
    external_id: `example/repo-${randomUUID().slice(0, 8)}`,
  });
  expect(repo.statusCode).toBe(201);
  return { o, m, mgr, dev, stranger, orgId, projectId, repositoryId: repo.json().id as string };
}

type World = Awaited<ReturnType<typeof world>>;

async function addIntegration(
  w: World,
  adapterType: string,
  opts: { status?: string; syncMode?: string } = {},
): Promise<string> {
  const [row] = await owner`insert into repository_integrations
      (organization_id, project_id, repository_id, adapter_type, adapter_version, sync_mode, status)
    values (${w.orgId}, ${w.projectId}, ${w.repositoryId}, ${adapterType}, '1.0.0',
      ${opts.syncMode ?? "hybrid"}, ${opts.status ?? "active"})
    returning id`;
  return row?.id as string;
}

async function addRun(
  w: World,
  integrationId: string,
  run: {
    result: "succeeded" | "failed";
    finishedAt: Date;
    diagnostics?: object[];
    error?: string;
    kind?: string;
  },
): Promise<string> {
  const startedAt = new Date(run.finishedAt.getTime() - 1000);
  const [row] = await owner`insert into sync_runs
      (organization_id, project_id, repository_id, integration_id, kind, result, commit_sha, adapter_version,
       started_at, finished_at, counts, diagnostics, task_sources, error)
    values (${w.orgId}, ${w.projectId}, ${w.repositoryId}, ${integrationId}, ${run.kind ?? "full"}, ${run.result},
      ${run.result === "failed" ? null : "a".repeat(40)}, '1.0.0', ${startedAt}, ${run.finishedAt},
      ${owner.json({ tasks: { applied: 2 } } as never)}, ${owner.json((run.diagnostics ?? []) as never)},
      ${owner.json([{ path: "TASKS.md", configured: false }] as never)}, ${run.error ?? null})
    returning id`;
  return row?.id as string;
}

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
const healthUrl = (repositoryId: string) => `/api/repositories/${repositoryId}/health`;
const syncUrl = (repositoryId: string) => `/api/repositories/${repositoryId}/sync`;

const UNMAPPED = {
  area: "tasks",
  code: "unmapped_status",
  severity: "warning",
  path: "BACKLOG.md",
  line: 25,
  external_id: "TASK-5",
  message: "TASK-5: on hold is not mapped",
};
const MISSING_TITLE = {
  area: "tasks",
  code: "missing_title",
  severity: "error",
  path: "BACKLOG.md",
  line: 31,
  external_id: "TASK-6",
  message: "TASK-6 has no title",
};

describe("GET /api/repositories/:repositoryId/health", () => {
  it("shows each integration's health, adapter version, latest runs and diagnostics", async () => {
    const w = await world();
    const markdown = await addIntegration(w, "markdown");
    const older = await addRun(w, markdown, { result: "succeeded", finishedAt: minutesAgo(120) });
    const latest = await addRun(w, markdown, {
      result: "succeeded",
      finishedAt: minutesAgo(5),
      diagnostics: [UNMAPPED, MISSING_TITLE],
    });

    const res = await call("GET", healthUrl(w.repositoryId), w.mgr.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ repository_id: w.repositoryId, last_synced_at: null });
    expect(body.integrations).toHaveLength(1);
    const entry = body.integrations[0];
    expect(entry).toMatchObject({
      integration_id: markdown,
      adapter_type: "markdown",
      adapter_version: "1.0.0",
      sync_mode: "hybrid",
      status: "active",
      health: "degraded",
      paused: false,
      reasons: ["diagnostic_errors"],
      diagnostics: [UNMAPPED, MISSING_TITLE],
      task_sources: [{ path: "TASKS.md", configured: false }],
    });
    expect(entry.last_success_at).toBe(entry.runs[0].finished_at);
    expect(entry.runs.map((r: { id: string }) => r.id)).toEqual([latest, older]);
    expect(entry.runs[0]).toMatchObject({
      kind: "full",
      result: "succeeded",
      commit_sha: "a".repeat(40),
      adapter_version: "1.0.0",
      counts: { tasks: { applied: 2 } },
      diagnostic_counts: { error: 1, warning: 1 },
      error: null,
    });
  });

  it("derives ok, down, never synced, stale and paused (OQ-133)", async () => {
    const w = await world();
    const ok = await addIntegration(w, "a-ok");
    await addRun(w, ok, { result: "succeeded", finishedAt: minutesAgo(10), diagnostics: [UNMAPPED] });
    const down = await addIntegration(w, "b-down", { status: "error" });
    await addRun(w, down, { result: "succeeded", finishedAt: minutesAgo(60) });
    await addRun(w, down, {
      result: "failed",
      finishedAt: minutesAgo(30),
      error: "Error: reader unavailable",
    });
    await addIntegration(w, "c-never");
    await addIntegration(w, "d-push", { syncMode: "push" });
    const stale = await addIntegration(w, "e-stale");
    await addRun(w, stale, { result: "succeeded", finishedAt: minutesAgo(60 * 30) });
    const paused = await addIntegration(w, "f-paused", { status: "paused" });
    await addRun(w, paused, { result: "succeeded", finishedAt: minutesAgo(60 * 30) });

    const res = await call("GET", healthUrl(w.repositoryId), w.mgr.cookie);
    expect(res.statusCode).toBe(200);
    const byType = Object.fromEntries(
      res.json().integrations.map((i: { adapter_type: string }) => [i.adapter_type, i]),
    );
    expect(byType["a-ok"]).toMatchObject({ health: "ok", reasons: [] });
    expect(byType["b-down"]).toMatchObject({
      health: "down",
      reasons: ["integration_error", "last_run_failed"],
    });
    expect(byType["b-down"].runs[0]).toMatchObject({
      result: "failed",
      commit_sha: null,
      error: "Error: reader unavailable",
    });
    expect(byType["b-down"].last_success_at).toBe(byType["b-down"].runs[1].finished_at);
    expect(byType["c-never"]).toMatchObject({ health: "degraded", reasons: ["never_synced"], runs: [] });
    expect(byType["d-push"]).toMatchObject({ health: "ok", reasons: [], last_success_at: null });
    expect(byType["e-stale"]).toMatchObject({ health: "degraded", reasons: ["stale"] });
    expect(byType["f-paused"]).toMatchObject({ health: "ok", paused: true, reasons: [] });
  });

  it("is for project managers: 403 for a developer, 404 outside the project or organization", async () => {
    const w = await world();
    expect((await call("GET", healthUrl(w.repositoryId), w.o.cookie)).statusCode).toBe(200);
    const dev = await call("GET", healthUrl(w.repositoryId), w.dev.cookie);
    expect(dev.statusCode).toBe(403);
    expect(dev.json().error).toBe("forbidden");
    for (const who of [w.m, w.stranger]) {
      const res = await call("GET", healthUrl(w.repositoryId), who.cookie);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: "not_found", message: "Repository not found" });
    }
    expect((await call("GET", healthUrl(randomUUID()), w.mgr.cookie)).statusCode).toBe(404);
    expect((await call("GET", healthUrl("nope"), w.mgr.cookie)).statusCode).toBe(400);
    expect((await call("GET", healthUrl(w.repositoryId))).statusCode).toBe(401);
  });
});

describe("POST /api/repositories/:repositoryId/sync", () => {
  it("queues one full resync per integration that is not paused, each audited (OQ-130)", async () => {
    const w = await world();
    const markdown = await addIntegration(w, "markdown");
    const docs = await addIntegration(w, "docs");
    await addIntegration(w, "paused", { status: "paused" });
    queued = [];

    const res = await call("POST", syncUrl(w.repositoryId), w.mgr.cookie, { kind: "full" });
    expect(res.statusCode).toBe(202);
    const body = res.json();
    expect(body.repository_id).toBe(w.repositoryId);
    expect(body.jobs.map((j: { integration_id: string }) => j.integration_id).sort()).toEqual(
      [markdown, docs].sort(),
    );
    expect(queued.map((j) => j.id)).toEqual(body.jobs.map((j: { job_id: string }) => j.job_id));
    for (const job of queued) {
      expect(job.id).not.toContain(":");
      // No user: the sync runs as the system; the audit entry names who asked.
      expect(job.data).toEqual({
        organization_id: w.orgId,
        project_id: w.projectId,
        kind: "full",
        integration_id: job.data.integration_id,
      });
    }
    const audit =
      await owner`select action, actor_id, target_type, target_id, project_id, after from audit_log
      where organization_id = ${w.orgId} and action = 'integration.sync_requested' order by target_id`;
    expect(audit).toHaveLength(2);
    for (const row of audit) {
      expect(row).toMatchObject({
        actor_id: w.mgr.userId,
        target_type: "repository_integration",
        project_id: w.projectId,
        after: { kind: "full", repository_id: w.repositoryId },
      });
    }
  });

  it("takes an empty body as a full resync", async () => {
    const w = await world();
    await addIntegration(w, "markdown");
    queued = [];
    const res = await call("POST", syncUrl(w.repositoryId), w.mgr.cookie);
    expect(res.statusCode).toBe(202);
    expect(queued).toHaveLength(1);
  });

  it("refuses a repository without integration, or with every integration paused (409)", async () => {
    const w = await world();
    const none = await call("POST", syncUrl(w.repositoryId), w.mgr.cookie, { kind: "full" });
    expect(none.statusCode).toBe(409);
    expect(none.json().error).toBe("no_integration");
    await addIntegration(w, "markdown", { status: "paused" });
    const paused = await call("POST", syncUrl(w.repositoryId), w.mgr.cookie, { kind: "full" });
    expect(paused.statusCode).toBe(409);
    expect(paused.json().error).toBe("integration_paused");
  });

  it("answers 503 when the queue is down, and leaves no audit entry", async () => {
    const w = await world();
    await addIntegration(w, "markdown");
    queueDown = true;
    try {
      const res = await call("POST", syncUrl(w.repositoryId), w.mgr.cookie, { kind: "full" });
      expect(res.statusCode).toBe(503);
      expect(res.json().error).toBe("unavailable");
    } finally {
      queueDown = false;
    }
    const without = await call("POST", syncUrl(w.repositoryId), w.mgr.cookie, { kind: "full" }, noQueue);
    expect(without.statusCode).toBe(503);
    const [row] = await owner`select count(*)::int as n from audit_log
      where organization_id = ${w.orgId} and action = 'integration.sync_requested'`;
    expect(row?.n).toBe(0);
  });

  it("is for project managers, and takes only `full`", async () => {
    const w = await world();
    await addIntegration(w, "markdown");
    expect((await call("POST", syncUrl(w.repositoryId), w.dev.cookie, { kind: "full" })).statusCode).toBe(
      403,
    );
    expect(
      (await call("POST", syncUrl(w.repositoryId), w.stranger.cookie, { kind: "full" })).statusCode,
    ).toBe(404);
    const initial = await call("POST", syncUrl(w.repositoryId), w.mgr.cookie, { kind: "initial" });
    expect(initial.statusCode).toBe(400);
    expect(initial.json().error).toBe("validation_failed");
  });
});
