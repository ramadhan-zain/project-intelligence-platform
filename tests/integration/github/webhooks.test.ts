// GitHub App webhook intake (T-040, FR-4.1–FR-4.3, NFR-9, OQ-138) against real PostgreSQL, fed by the mock's signed
// fixtures (T-045): the signature is checked before parsing, installation events connect and disconnect the two
// sample repositories (audited) and queue their initial sync, every event of the mapping table becomes its
// platform event, and a redelivery is stored once. The initial sync then reads the repository through the GitHub
// reader over the mock and records `git.repository_connected`.
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildServer, type EventJob, type SyncJob } from "@pip/api/server";
import { createDatabase, createSql, withTenant } from "@pip/db";
import { githubReaderFactory } from "@pip/worker/providers/github";
import type { JobContext } from "@pip/worker/runtime";
import { createSyncJobHandler, type SyncJobData } from "@pip/worker/sync";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGithubMock, sampleRepositories } from "../../../tools/github_mock/src/server.js";
import { FIXTURES_DIR, loadManifest, sendFixture, sign } from "../../../tools/github_mock/src/webhook.js";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = createSql(TEST_OWNER_URL);
const appSql = createSql(TEST_APP_URL);
const { db } = createDatabase(appSql);
const SECRET = `whsec_${randomBytes(16).toString("hex")}`;
const reposDir = fileURLToPath(new URL("../../fixtures/repos/", import.meta.url));
const mock = createGithubMock(sampleRepositories(reposDir));

const events: EventJob[] = [];
const syncJobs: { id: string; data: SyncJob }[] = [];
let app: FastifyInstance;
let url: string;
let mockUrl: string;

const org = randomUUID();
const project = randomUUID();
const repoA = randomUUID();
const repoB = randomUUID();

beforeAll(async () => {
  app = buildServer({
    checks: {},
    githubWebhooks: {
      db,
      secret: SECRET,
      enqueue: async (jobs) => {
        events.push(...jobs);
      },
      enqueueSync: async (jobs) => {
        syncJobs.push(...jobs);
      },
    },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/webhooks/github`;
  mockUrl = await mock.listen(0);

  await owner`insert into organizations (id, name, slug) values (${org}, 'webhooks', ${`webhooks-${org}`})`;
  await owner`insert into projects (id, organization_id, name) values (${project}, ${org}, 'webhooks')`;
  for (const [id, name] of [
    [repoA, "pip-sample/repo-a"],
    [repoB, "pip-sample/repo-b"],
  ] as const) {
    await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
      values (${id}, ${org}, ${project}, 'github', ${name}, ${`https://github.com/${name}`}, 'main')`;
  }
});

afterAll(async () => {
  await app.close();
  await mock.close();
  for (const table of [
    "sync_runs",
    "pull_request_status_history",
    "pull_requests",
    "commits",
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
  ]) {
    await owner`delete from ${owner(table)} where organization_id = ${org}`;
  }
  await owner`delete from organizations where id = ${org}`;
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

const manifest = loadManifest();
const send = (fixture: string, delivery?: string) =>
  sendFixture(fixture, { url, secret: SECRET, ...(delivery ? { delivery } : {}) });

/** Posts `body` signed (or with the given signature) as GitHub would. */
const post = (body: string, headers: Record<string, string>) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-github-delivery": randomUUID(), ...headers },
    body,
  });

const integrations = () =>
  owner`select id, repository_id, adapter_type, sync_mode, status, configuration from repository_integrations
    where organization_id = ${org} and adapter_type = 'github' order by repository_id = ${repoA} desc`;
const stored = () =>
  owner`select event_type, entity_type, entity_external_id, external_event_id, source_type, source_name,
      repository_id, payload
    from project_events where organization_id = ${org} order by occurred_at, external_event_id`;

describe("signature (NFR-9)", () => {
  it("refuses a missing or wrong signature with 401 before the body is parsed", async () => {
    const body = readFileSync(join(FIXTURES_DIR, "push.json"), "utf8");
    for (const headers of [
      { "x-github-event": "push" },
      { "x-github-event": "push", "x-hub-signature-256": sign(body, "another-secret") },
      { "x-github-event": "push", "x-hub-signature-256": "sha256=zz" },
    ] as Record<string, string>[]) {
      const res = await post(body, headers);
      expect(res.status).toBe(401);
      expect(((await res.json()) as { error: string }).error).toBe("unauthorized");
    }
    // Not JSON at all: still 401 when unsigned, so nothing was parsed.
    expect((await post("{not json", { "x-github-event": "push" })).status).toBe(401);
    // Signed but not JSON: 400.
    const bad = await post("{not json", {
      "x-github-event": "push",
      "x-hub-signature-256": sign("{not json", SECRET),
    });
    expect(bad.status).toBe(400);
    expect((await stored()).length).toBe(0);
  });

  it("answers a signed ping without storing anything", async () => {
    const res = await send("ping");
    expect(res.status).toBe(202);
    expect(JSON.parse(res.body)).toMatchObject({ event: "ping", result: "ignored" });
  });
});

describe("delivery flow (FR-4.1–FR-4.3)", () => {
  it("ignores events of repositories not yet connected", async () => {
    const res = await send("push");
    expect(res.status).toBe(202);
    expect(JSON.parse(res.body)).toMatchObject({ result: "ignored" });
    expect((await stored()).length).toBe(0);
  });

  it("connects both sample repositories on installation_repositories.added, audited, and queues initial syncs", async () => {
    const delivery = manifest["installation_repositories.added"]?.delivery as string;
    const res = await send("installation_repositories.added", delivery);
    expect(res.status).toBe(202);
    expect(JSON.parse(res.body)).toMatchObject({ result: "stored" });

    const rows = await integrations();
    expect(rows).toEqual([
      expect.objectContaining({
        repository_id: repoA,
        sync_mode: "hybrid",
        status: "pending",
        configuration: { github: { installation_id: 900001, repository_id: 700001, account: "pip-sample" } },
      }),
      expect.objectContaining({ repository_id: repoB, status: "pending" }),
    ]);
    const mine = syncJobs.filter((j) => j.data.organization_id === org);
    expect(mine.map((j) => j.data)).toEqual(
      rows.map((r) => ({ organization_id: org, project_id: project, kind: "initial", integration_id: r.id })),
    );

    const audit = await owner`select action, actor_type, actor_id, target_id, project_id, after from audit_log
      where organization_id = ${org} and action = 'integration.created' order by target_id`;
    expect(audit).toHaveLength(2);
    for (const entry of audit) {
      expect(entry).toMatchObject({
        actor_type: "system",
        actor_id: null,
        project_id: project,
        after: { adapter_type: "github", installation_id: 900001, reconnected: false },
      });
    }

    // Redelivered: nothing new, nothing audited, nothing queued again.
    const again = await send("installation_repositories.added", delivery);
    expect(JSON.parse(again.body)).toMatchObject({ connected: 0 });
    expect(await integrations()).toHaveLength(2);
    expect(syncJobs.filter((j) => j.data.organization_id === org)).toHaveLength(2);
    const [{ n }] = (await owner`select count(*)::int as n from audit_log
      where organization_id = ${org} and action = 'integration.created'`) as [{ n: number }];
    expect(n).toBe(2);
  });

  it("maps every event of the mapping table to its platform event, stored and queued", async () => {
    const before = events.length;
    for (const fixture of Object.keys(manifest)) {
      if (fixture === "ping" || fixture.startsWith("installation")) continue;
      const res = await send(fixture, manifest[fixture]?.delivery);
      expect(res.status, fixture).toBe(202);
      expect(JSON.parse(res.body).result, fixture).toBe("stored");
    }
    const rows = await stored();
    const summary = rows.map((r) => [
      r.event_type,
      r.entity_type,
      r.entity_external_id,
      r.repository_id === repoA ? "repo-a" : "repo-b",
      (r.payload as { action?: string }).action ?? null,
    ]);
    expect(summary).toEqual(
      expect.arrayContaining([
        ["git.branch_created", "branch", "feature/TASK-3-audit-log-export", "repo-a", null],
        ["git.push", "branch", "feature/TASK-3-audit-log-export", "repo-a", null],
        ["git.commit_created", "commit", "b09787a0bf639a2aac9f3b586fd0d7d845b5bfb3", "repo-a", null],
        ["git.commit_created", "commit", "cc8836d4eb7056f119546b5b1f3cdf93e75aa49c", "repo-a", null],
        ["git.pull_request", "pull_request", "7", "repo-a", "opened"],
        ["git.pull_request", "pull_request", "7", "repo-a", "updated"],
        ["git.pull_request", "pull_request", "7", "repo-a", "approved"],
        ["git.pull_request", "pull_request", "7", "repo-a", "merged"],
        ["git.pull_request", "pull_request", "3", "repo-b", "changes_requested"],
        ["git.pull_request", "pull_request", "3", "repo-b", "closed"],
        ["git.release", "release", "v1.0.0", "repo-a", null],
      ]),
    );
    expect(rows).toHaveLength(11);
    expect(new Set(rows.map((r) => `${r.source_type}/${r.source_name}`))).toEqual(
      new Set(["git_provider/github"]),
    );

    const commit = rows.find((r) => r.entity_external_id === "cc8836d4eb7056f119546b5b1f3cdf93e75aa49c");
    expect(commit?.payload).toMatchObject({
      message: "Add CSV header row\n\nKeeps column order stable for TASK-3.",
      author: { name: "sample-dev", login: "sample-dev" },
      branch: "feature/TASK-3-audit-log-export",
      changed_files: ["src/audit-export.ts"],
    });
    const merged = rows.find((r) => (r.payload as { action?: string }).action === "merged");
    expect(merged?.payload).toMatchObject({
      merged_at: "2026-12-01T15:00:00Z",
      merge_commit_sha: "3bada7302aeca9384bda42580f08e2837eff35c1",
      head_branch: "feature/TASK-3-audit-log-export",
      base_branch: "main",
    });
    const approved = rows.find((r) => (r.payload as { action?: string }).action === "approved");
    expect(approved?.payload).toMatchObject({ author: { login: "sample-reviewer" } });

    // One push delivery yields three events with distinct ids (T-024 note).
    const pushDelivery = manifest.push?.delivery;
    expect(rows.filter((r) => r.external_event_id.startsWith(`${pushDelivery}:`))).toHaveLength(3);
    const mine = events.slice(before).filter((e) => e.organization_id === org);
    expect(mine).toHaveLength(11);
    const [{ unqueued }] = (await owner`select count(*)::int as unqueued from project_events
      where organization_id = ${org} and enqueued_at is null`) as [{ unqueued: number }];
    expect(unqueued).toBe(0);
  });

  it("stores a redelivered X-GitHub-Delivery once", async () => {
    const count = (await stored()).length;
    const before = events.length;
    for (const fixture of ["push", "pull_request.opened", "release.published"]) {
      const res = await send(fixture, manifest[fixture]?.delivery);
      expect(res.status).toBe(202);
      const body = JSON.parse(res.body);
      expect(body.duplicates, fixture).toBeGreaterThan(0);
    }
    expect((await stored()).length).toBe(count);
    expect(events.slice(before).filter((e) => e.organization_id === org)).toHaveLength(0);

    // A fresh delivery id is a new delivery.
    await send("create.branch");
    expect((await stored()).length).toBe(count + 1);
  });

  it("skips actions it does not consume: a tag created, a comment review, a labelled pull request", async () => {
    const count = (await stored()).length;
    const create = JSON.parse(readFileSync(join(FIXTURES_DIR, "create.branch.json"), "utf8"));
    const review = JSON.parse(readFileSync(join(FIXTURES_DIR, "pull_request_review.approved.json"), "utf8"));
    const pr = JSON.parse(readFileSync(join(FIXTURES_DIR, "pull_request.opened.json"), "utf8"));
    for (const [event, body] of [
      ["create", { ...create, ref_type: "tag", ref: "v9" }],
      ["pull_request_review", { ...review, review: { ...review.review, state: "commented" } }],
      ["pull_request", { ...pr, action: "labeled" }],
      ["issues", { action: "opened", repository: pr.repository }],
    ] as const) {
      const text = JSON.stringify(body);
      const res = await post(text, { "x-github-event": event, "x-hub-signature-256": sign(text, SECRET) });
      expect(res.status, event).toBe(202);
      expect(((await res.json()) as { result: string }).result, event).toBe("ignored");
    }
    expect((await stored()).length).toBe(count);
  });

  it("runs the initial sync through the GitHub reader over the mock and records git.repository_connected", async () => {
    const [integration] = await integrations();
    const handler = createSyncJobHandler(githubReaderFactory({ apiUrl: mockUrl }), () => {});
    const report = await withTenant(db, { orgId: org, userId: null }, (tx) =>
      handler({
        job: { data: { organization_id: org, kind: "initial", integration_id: integration?.id } },
        tenant: { orgId: org, userId: null },
        tx,
      } as unknown as JobContext<SyncJobData>),
    );
    expect(report).toMatchObject({ integration_id: integration?.id });

    const [connected] = await owner`select entity_external_id, payload from project_events
      where organization_id = ${org} and event_type = 'git.repository_connected'`;
    expect(connected).toEqual({
      entity_external_id: "main",
      payload: {
        provider: "github",
        external_id: "700001",
        full_name: "pip-sample/repo-a",
        default_branch: "main",
      },
    });
    const [repo] =
      await owner`select integration_status, last_synced_at from repositories where id = ${repoA}`;
    expect(repo?.integration_status).toBe("active");
    const tasks = await owner`select count(*)::int as n from tasks where integration_id = ${integration?.id}`;
    expect(tasks[0]?.n).toBeGreaterThan(0);
  });

  it("disconnects on installation_repositories.removed (audited) and stores nothing more for it", async () => {
    const added = JSON.parse(
      readFileSync(join(FIXTURES_DIR, "installation_repositories.added.json"), "utf8"),
    );
    const removed = JSON.stringify({
      ...added,
      action: "removed",
      repositories_removed: added.repositories_added.filter((r: { id: number }) => r.id === 700002),
      repositories_added: [],
    });
    const res = await post(removed, {
      "x-github-event": "installation_repositories",
      "x-hub-signature-256": sign(removed, SECRET),
    });
    expect(await res.json()).toMatchObject({ disconnected: 1 });

    const rows = await integrations();
    expect(rows.map((r) => r.status)).toEqual(["active", "paused"]);
    const [repo] = await owner`select integration_status from repositories where id = ${repoB}`;
    expect(repo?.integration_status).toBe("paused");
    const audit = await owner`select actor_type, target_id, before, after from audit_log
      where organization_id = ${org} and action = 'integration.deleted'`;
    expect(audit).toEqual([
      {
        actor_type: "system",
        target_id: rows[1]?.id,
        before: { repository_id: repoB, adapter_type: "github", status: "pending" },
        after: { status: "paused", installation_id: 900001 },
      },
    ]);

    const count = (await stored()).length;
    const unmerged = await send("pull_request.closed.unmerged");
    expect(JSON.parse(unmerged.body)).toMatchObject({ result: "ignored" });
    expect((await stored()).length).toBe(count);

    // Added again: the same integration comes back, audited as a reconnection, and its initial sync is queued.
    const readd = JSON.stringify({ ...added, repositories_added: JSON.parse(removed).repositories_removed });
    await post(readd, {
      "x-github-event": "installation_repositories",
      "x-hub-signature-256": sign(readd, SECRET),
    });
    const back = await integrations();
    expect(back.map((r) => r.status)).toEqual(["active", "pending"]);
    expect(back[1]?.id).toBe(rows[1]?.id);
    const [reconnected] = await owner`select after from audit_log where organization_id = ${org}
      and action = 'integration.created' and target_id = ${rows[1]?.id} order by created_at desc limit 1`;
    expect(reconnected?.after).toMatchObject({ reconnected: true });
  });

  it("disconnects every repository of an uninstalled App (installation.deleted)", async () => {
    const added = JSON.parse(
      readFileSync(join(FIXTURES_DIR, "installation_repositories.added.json"), "utf8"),
    );
    const deleted = JSON.stringify({
      action: "deleted",
      installation: added.installation,
      repositories: added.repositories_added,
      sender: added.sender,
    });
    const res = await post(deleted, {
      "x-github-event": "installation",
      "x-hub-signature-256": sign(deleted, SECRET),
    });
    expect(await res.json()).toMatchObject({ disconnected: 2 });
    expect((await integrations()).map((r) => r.status)).toEqual(["paused", "paused"]);
  });
});
