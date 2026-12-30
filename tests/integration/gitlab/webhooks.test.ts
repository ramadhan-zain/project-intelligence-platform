// GitLab webhooks (T-095, FR-4.10, FR-4.3, NFR-9; OQ-173) against real PostgreSQL: the secret token is checked
// before the body is parsed; the first delivery for a registered GitLab repository connects it (audited) and
// queues its initial sync; each GitLab fixture yields the same platform events as its GitHub counterpart sent to
// the GitHub route; a retried delivery is stored once; the stored events apply like GitHub's (pull request,
// commits); the initial sync reads the repository through the GitLab reader and records `git.repository_connected`.
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildServer, type EventJob, type SyncJob } from "@pip/api/server";
import { createDatabase, createSql, getProjectEvent, withTenant } from "@pip/db";
import { processEvent } from "@pip/worker/processors";
import { gitlabReaderFactory } from "@pip/worker/providers/gitlab";
import type { JobContext } from "@pip/worker/runtime";
import { createSyncJobHandler, folderReader, type SyncJobData } from "@pip/worker/sync";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURES_DIR as GITHUB_FIXTURES, sign } from "../../../tools/github_mock/src/webhook.js";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = createSql(TEST_OWNER_URL);
const appSql = createSql(TEST_APP_URL);
const { db } = createDatabase(appSql);
const GITHUB_SECRET = randomBytes(16).toString("hex");
const GITLAB_SECRET = `glwh_${randomBytes(16).toString("hex")}`;
const GITLAB_FIXTURES = fileURLToPath(new URL("../../fixtures/gitlab/", import.meta.url));
const REPO_A = fileURLToPath(new URL("../../fixtures/repos/repo-a/", import.meta.url));
// A namespace of this run only: other suites register `pip-sample/…` repositories too.
const NS = `pip-gl-${randomUUID().slice(0, 8)}`;

const events: EventJob[] = [];
const syncJobs: { id: string; data: SyncJob }[] = [];
let app: FastifyInstance;
let base: string;

const hub = { org: randomUUID(), project: randomUUID(), repo: randomUUID(), repoB: randomUUID() };
const lab = { org: randomUUID(), project: randomUUID(), repo: randomUUID(), repoB: randomUUID() };

beforeAll(async () => {
  const intake = {
    db,
    enqueue: async (jobs: EventJob[]) => {
      events.push(...jobs);
    },
    enqueueSync: async (jobs: { id: string; data: SyncJob }[]) => {
      syncJobs.push(...jobs);
    },
  };
  app = buildServer({
    checks: {},
    githubWebhooks: { ...intake, secret: GITHUB_SECRET },
    gitlabWebhooks: { ...intake, secret: GITLAB_SECRET },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/webhooks`;

  for (const [w, provider] of [
    [hub, "github"],
    [lab, "gitlab"],
  ] as const) {
    await owner`insert into organizations (id, name, slug) values (${w.org}, ${provider}, ${`${provider}-${w.org}`})`;
    await owner`insert into projects (id, organization_id, name) values (${w.project}, ${w.org}, ${provider})`;
    const host = provider === "github" ? "github.com" : "gitlab.example.com";
    for (const [id, name] of [
      [w.repo, "repo-a"],
      [w.repoB, "repo-b"],
    ] as const) {
      await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url,
          default_branch)
        values (${id}, ${w.org}, ${w.project}, ${provider}, ${`${NS}/${name}`}, ${`https://${host}/${NS}/${name}`},
          'main')`;
    }
  }
  // The GitHub repositories are connected through the App already (T-040).
  for (const [id, ghId] of [
    [hub.repo, 700001],
    [hub.repoB, 700002],
  ] as const) {
    await owner`insert into repository_integrations (organization_id, project_id, repository_id, adapter_type,
        adapter_version, configuration, sync_mode, status)
      values (${hub.org}, ${hub.project}, ${id}, 'github', '1.0.0',
        ${owner.json({ github: { installation_id: 1, repository_id: ghId, account: NS } })}, 'hybrid', 'active')`;
  }
});

afterAll(async () => {
  await app.close();
  for (const w of [hub, lab]) {
    // Children first; a table this suite never wrote to is skipped.
    for (const table of [
      "release_commits",
      "releases",
      "task_commits",
      "task_pull_requests",
      "task_branches",
      "pull_request_status_history",
      "pull_requests",
      "commits",
      "branches",
      "sync_conflicts",
      "task_versions",
      "tasks",
      "technical_decisions",
      "document_versions",
      "documents",
      "sync_runs",
      "sync_results",
      "dead_letter_events",
      "project_events",
      "repository_integrations",
      "repositories",
      "audit_log",
      "projects",
    ]) {
      const [exists] = await owner`select to_regclass(${`public.${table}`}) as t`;
      if (exists?.t) await owner`delete from ${owner(table)} where organization_id = ${w.org}`;
    }
    await owner`delete from organizations where id = ${w.org}`;
  }
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

const fixture = (dir: string, name: string) =>
  readFileSync(join(dir, `${name}.json`), "utf8").replaceAll("pip-sample/", `${NS}/`);

const EVENT_NAMES: Record<string, string> = {
  push: "Push Hook",
  merge_request: "Merge Request Hook",
  release: "Release Hook",
};

/** Posts a GitLab fixture as GitLab would; `key` is the `Idempotency-Key` GitLab keeps across retries. */
async function sendGitlab(
  name: string,
  options: { key?: string; token?: string | null; body?: string } = {},
) {
  const body = options.body ?? fixture(GITLAB_FIXTURES, name);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-gitlab-event": EVENT_NAMES[name.split(".")[0] as string] as string,
    "idempotency-key": options.key ?? randomUUID(),
  };
  if (options.token !== null) headers["x-gitlab-token"] = options.token ?? GITLAB_SECRET;
  return fetch(`${base}/gitlab`, { method: "POST", headers, body });
}

const GITHUB_EVENTS: Record<string, string> = {
  push: "push",
  "create.branch": "create",
  "pull_request.opened": "pull_request",
  "pull_request.synchronize": "pull_request",
  "pull_request_review.approved": "pull_request_review",
  "pull_request.closed.merged": "pull_request",
  "pull_request.closed.unmerged": "pull_request",
  "release.published": "release",
};

async function sendGithub(name: string) {
  const body = fixture(GITHUB_FIXTURES, name);
  const res = await fetch(`${base}/github`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": GITHUB_EVENTS[name] as string,
      "x-github-delivery": randomUUID(),
      "x-hub-signature-256": sign(body, GITHUB_SECRET),
    },
    body,
  });
  expect(res.status).toBe(202);
}

interface StoredEvent {
  event_type: string;
  entity_type: string;
  entity_external_id: string;
  source_name: string;
  occurred_at: Date;
  payload: Record<string, unknown>;
}

const stored = (orgId: string) =>
  owner<StoredEvent[]>`select event_type, entity_type, entity_external_id, source_name, occurred_at, payload
    from project_events where organization_id = ${orgId} and source_type = 'git_provider'
    order by created_at, external_event_id`;

/**
 * What both providers must agree on. Left out: URLs (each provider's own), whether a push was forced (GitLab does
 * not say), who is named on a pull request action other than open and approval (GitLab names who acted, not the
 * author), a release's `target_commitish` (GitLab names the commit, GitHub the branch), and when a branch was
 * created (neither says; it is the time received), and the merge commit of a pull request not merged (GitHub's
 * test merge). Times compare as instants.
 */
function comparable(e: StoredEvent) {
  const p: Record<string, unknown> = { ...e.payload };
  delete p.url;
  delete p.forced;
  if (e.event_type === "git.pull_request" && !["opened", "approved"].includes(String(p.action)))
    delete p.author;
  if (e.event_type === "git.pull_request" && p.author)
    p.author = { login: (p.author as { login: unknown }).login };
  if (e.event_type === "git.release") delete p.target_commitish;
  // GitHub names a test merge commit on an open pull request; only a merge's commit means something.
  if (e.event_type === "git.pull_request" && p.action !== "merged") delete p.merge_commit_sha;
  for (const key of ["merged_at", "published_at", "committed_at"]) {
    if (typeof p[key] === "string") p[key] = new Date(p[key] as string).toISOString();
  }
  return {
    event_type: e.event_type,
    entity_type: e.entity_type,
    entity_external_id: e.entity_external_id,
    ...(e.event_type === "git.branch_created" ? {} : { occurred_at: e.occurred_at.toISOString() }),
    payload: p,
  };
}

describe("authentication (NFR-9)", () => {
  it("refuses a missing or wrong token with 401 before the body is parsed; needs the event and delivery", async () => {
    expect((await sendGitlab("push", { token: null })).status).toBe(401);
    expect((await sendGitlab("push", { token: `${GITLAB_SECRET}x` })).status).toBe(401);
    expect((await sendGitlab("push", { token: null, body: "{not json" })).status).toBe(401);
    expect((await sendGitlab("push", { body: "{not json" })).status).toBe(400);
    const noDelivery = await fetch(`${base}/gitlab`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-gitlab-token": GITLAB_SECRET,
        "x-gitlab-event": "Push Hook",
      },
      body: fixture(GITLAB_FIXTURES, "push"),
    });
    expect(noDelivery.status).toBe(400);
    expect(await stored(lab.org)).toEqual([]);
  });

  it("ignores a repository nobody registered", async () => {
    const body = fixture(GITLAB_FIXTURES, "push").replaceAll(`${NS}/repo-a`, `${NS}/unknown`);
    const res = await sendGitlab("push", { body });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ result: "ignored" });
    expect(
      await owner`select 1 from repository_integrations where organization_id = ${lab.org}`,
    ).toHaveLength(0);
  });
});

describe("delivery flow (FR-4.10)", () => {
  it("connects the repository on its first delivery, audited, and queues the initial sync", async () => {
    const res = await sendGitlab("push.new_branch");
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ result: "stored", connected: 1 });
    const [integration] = await owner`select id, adapter_type, sync_mode, status, configuration
      from repository_integrations where repository_id = ${lab.repo}`;
    expect(integration).toMatchObject({
      adapter_type: "gitlab",
      sync_mode: "hybrid",
      status: "pending",
      configuration: { gitlab: { project_id: 800001 } },
    });
    expect(syncJobs.filter((j) => j.data.organization_id === lab.org).map((j) => j.data)).toEqual([
      { organization_id: lab.org, project_id: lab.project, kind: "initial", integration_id: integration?.id },
    ]);
    const audit = await owner`select action, actor_type, after from audit_log
      where organization_id = ${lab.org} and action = 'integration.created'`;
    expect(audit).toEqual([
      {
        action: "integration.created",
        actor_type: "system",
        after: expect.objectContaining({
          adapter_type: "gitlab",
          gitlab_project_id: 800001,
          reconnected: false,
        }),
      },
    ]);
    // A second delivery connects nothing more.
    expect(await (await sendGitlab("push")).json()).not.toHaveProperty("connected");
    expect(syncJobs.filter((j) => j.data.organization_id === lab.org)).toHaveLength(1);
  });

  it("yields the same platform events as the GitHub equivalents", async () => {
    // The GitLab side: push.new_branch and push went in above; the rest now.
    for (const name of [
      "merge_request.open",
      "merge_request.update",
      "merge_request.approved",
      "merge_request.merge",
      "merge_request.close",
      "release.create",
    ]) {
      expect((await sendGitlab(name)).status).toBe(202);
    }
    for (const name of Object.keys(GITHUB_EVENTS)) await sendGithub(name);

    const fromGitlab = (await stored(lab.org)).map(comparable);
    const fromGithub = (await stored(hub.org)).map(comparable);
    // GitLab's new-branch push also says the branch's (empty) push; GitHub sends that as a push of its own.
    const extraPush = fromGitlab.find(
      (e) => e.event_type === "git.push" && (e.payload.before as string).startsWith("0000"),
    );
    expect(extraPush).toBeDefined();
    const sort = (list: ReturnType<typeof comparable>[]) => list.map((e) => JSON.stringify(e)).sort();
    expect(sort(fromGitlab.filter((e) => e !== extraPush))).toEqual(sort(fromGithub));
    expect(fromGitlab.map((e) => e.event_type).sort()).toEqual(
      [
        "git.branch_created",
        "git.push",
        "git.push",
        "git.commit_created",
        "git.commit_created",
        "git.pull_request",
        "git.pull_request",
        "git.pull_request",
        "git.pull_request",
        "git.pull_request",
        "git.release",
      ].sort(),
    );
    expect(new Set((await stored(lab.org)).map((e) => e.source_name))).toEqual(new Set(["gitlab"]));
  });

  it("stores a retried delivery (same Idempotency-Key) once", async () => {
    const key = randomUUID();
    const first = await (await sendGitlab("merge_request.update", { key })).json();
    const again = await (await sendGitlab("merge_request.update", { key })).json();
    expect(first).toMatchObject({ stored: 1, duplicates: 0 });
    expect(again).toMatchObject({ stored: 0, duplicates: 1 });
  });

  it("applies the stored events like GitHub's: the merge request and the commits", async () => {
    const mine = events.filter((j) => j.organization_id === lab.org);
    for (const job of mine) {
      await withTenant(db, { orgId: lab.org, userId: null }, async (tx) => {
        const event = await getProjectEvent(tx, job.event_id);
        if (event) await processEvent(tx, event);
      });
    }
    const prs =
      await owner`select number, status, head_branch, base_branch, merge_commit_sha from pull_requests
      where organization_id = ${lab.org} order by number`;
    expect(prs).toEqual([
      expect.objectContaining({ number: 3, status: "closed" }),
      expect.objectContaining({
        number: 7,
        status: "merged",
        head_branch: "feature/TASK-3-audit-log-export",
        base_branch: "main",
        merge_commit_sha: "3bada7302aeca9384bda42580f08e2837eff35c1",
      }),
    ]);
    const commits = await owner`select sha from commits where organization_id = ${lab.org} order by sha`;
    expect(commits.map((c) => c.sha)).toEqual(
      ["b09787a0bf639a2aac9f3b586fd0d7d845b5bfb3", "cc8836d4eb7056f119546b5b1f3cdf93e75aa49c"].sort(),
    );
  });
});

describe("the GitLab reader (FR-4.10)", () => {
  it("runs the initial sync over the GitLab API and records git.repository_connected", async () => {
    // A GitLab API double over the sample repository: the few v4 GETs the reader makes.
    const local = folderReader(REPO_A, { committedAt: "2026-12-01T09:00:00.000Z" });
    const head = await local.headCommit("main");
    const files = await local.listFiles(head.sha);
    const seen: string[] = [];
    const api = async (url: string) => {
      const u = new URL(url);
      seen.push(`${u.pathname}${u.search}`);
      const path = decodeURIComponent(u.pathname.replace(/^\/api\/v4\/projects\/800001/, ""));
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (path === "")
        return json({ id: 800001, path_with_namespace: `${NS}/repo-a`, default_branch: "main" });
      if (path === "/repository/branches/main")
        return json({ commit: { id: head.sha, committed_date: head.committed_at } });
      if (path === "/repository/tree") {
        const page = Number(u.searchParams.get("page"));
        const all = files.map((f) => ({ id: f.blob_sha, path: f.path, type: "blob" }));
        return json(all.slice((page - 1) * 100, page * 100));
      }
      if (path.startsWith("/repository/files/")) {
        const content = await local.readFile(head.sha, path.slice("/repository/files/".length));
        return json({ encoding: "base64", content: Buffer.from(content).toString("base64") });
      }
      if (path === "/repository/commits" || path === "/merge_requests") return json([]);
      return json({ message: "404 Not Found" }, 404);
    };
    const [integration] =
      await owner`select id from repository_integrations where repository_id = ${lab.repo}`;
    const handler = createSyncJobHandler(
      gitlabReaderFactory({ apiUrl: "https://gitlab.example.com/api/v4", fetch: api }),
      () => {},
    );
    const report = await withTenant(db, { orgId: lab.org, userId: null }, (tx) =>
      handler({
        job: { data: { organization_id: lab.org, kind: "initial", integration_id: integration?.id } },
        tenant: { orgId: lab.org, userId: null },
        tx,
      } as unknown as JobContext<SyncJobData>),
    );
    expect(report).toMatchObject({ integration_id: integration?.id });
    expect(seen.some((s) => s.startsWith("/api/v4/projects/800001/repository/tree"))).toBe(true);

    const [connected] = await owner`select entity_external_id, source_name, payload from project_events
      where organization_id = ${lab.org} and event_type = 'git.repository_connected'`;
    expect(connected).toEqual({
      entity_external_id: "main",
      source_name: "gitlab",
      payload: {
        provider: "gitlab",
        external_id: "800001",
        full_name: `${NS}/repo-a`,
        default_branch: "main",
      },
    });
    const [repo] = await owner`select integration_status from repositories where id = ${lab.repo}`;
    expect(repo?.integration_status).toBe("active");
    const [tasks] =
      await owner`select count(*)::int as n from tasks where integration_id = ${integration?.id}`;
    expect(tasks?.n).toBeGreaterThan(0);
  });
});
