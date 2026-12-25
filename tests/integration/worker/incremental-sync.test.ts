// Incremental and scheduled sync (T-053, FR-3.16, FR-3.8, OQ-017, OQ-139) against real PostgreSQL, through the
// GitHub reader over the mock (T-045) with commit history: after a push that changed one document only that
// document (and the configuration) is read; the consistency pull finds a change no webhook announced and applies
// it; a push to the default branch queues an incremental sync; new integrations are hybrid by default.
import { randomBytes, randomUUID } from "node:crypto";
import { appendFile, cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildServer, type SyncJob } from "@pip/api/server";
import { connectGithubIntegration, createDatabase, type TenantContext, withTenant } from "@pip/db";
import { githubReaderFactory } from "@pip/worker/providers/github";
import type { JobContext } from "@pip/worker/runtime";
import { createSyncJobHandler, runConsistencyPulls, type SyncJobData } from "@pip/worker/sync";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGithubMock, type MockRepository } from "../../../tools/github_mock/src/server.js";
import { sign } from "../../../tools/github_mock/src/webhook.js";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const app = createDatabase(postgres(TEST_APP_URL, { max: 2 }));
const fixtures = fileURLToPath(new URL("../../fixtures/repos/", import.meta.url));

const org = randomUUID();
const project = randomUUID();
const repo = randomUUID();
const FULL_NAME = `pip-incr-${org.slice(0, 8)}/repo-a`;
const tenant: TenantContext = { orgId: org, userId: null };

let scratch: string;
const versions: string[] = [];
const mockRepo: MockRepository = { folder: "", id: 710001 };
const mock = createGithubMock({ [FULL_NAME]: mockRepo });
let mockUrl: string;
/** Paths of every `contents` request the reader made. */
const reads: string[] = [];
let integrationId: string;

/** A copy of the latest version with `change` applied, as the next commit. */
async function nextVersion(change: (folder: string) => Promise<void>): Promise<string> {
  const folder = join(scratch, `v${versions.length + 1}`);
  await cp(versions.at(-1) as string, folder, { recursive: true });
  await change(folder);
  versions.push(folder);
  return folder;
}

/** Moves the branch head to `folder`, with every earlier version as history. */
function pushTo(folder: string) {
  mockRepo.folder = folder;
  mockRepo.history = versions.slice(0, versions.indexOf(folder));
}

const countingFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const content = /\/contents\/(.+)$/.exec(url.pathname);
  if (content?.[1]) reads.push(decodeURIComponent(content[1]));
  return fetch(input, init);
};

interface RunReport {
  kind: string;
  commit_sha?: string;
  removed?: { tasks?: number };
}

async function runJob(kind: SyncJobData["kind"]): Promise<RunReport> {
  const handler = createSyncJobHandler(
    githubReaderFactory({ apiUrl: mockUrl, fetch: countingFetch }),
    () => {},
  );
  reads.length = 0;
  return (await withTenant(app.db, tenant, (tx) =>
    handler({
      job: { data: { organization_id: org, kind, integration_id: integrationId } },
      tenant,
      tx,
    } as unknown as JobContext<SyncJobData>),
  )) as RunReport;
}

const documents = () =>
  owner`select external_id, content, source_commit from documents where integration_id = ${integrationId}
    order by external_id`;
const runs = () =>
  owner`select kind, result, commit_sha, counts from sync_runs where integration_id = ${integrationId}
    order by finished_at`;

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "pip-incremental-"));
  const v1 = join(scratch, "v1");
  await cp(join(fixtures, "repo-a"), v1, { recursive: true });
  versions.push(v1);
  pushTo(v1);
  mockUrl = await mock.listen(0);

  await owner`insert into organizations (id, name, slug) values (${org}, 'incremental', ${`incremental-${org}`})`;
  await owner`insert into projects (id, organization_id, name) values (${project}, ${org}, 'incremental')`;
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
    values (${repo}, ${org}, ${project}, 'github', ${FULL_NAME}, ${`https://github.com/${FULL_NAME}`}, 'main')`;
  const connected = await withTenant(app.db, tenant, (tx) =>
    connectGithubIntegration(
      tx,
      { projectId: project, repositoryId: repo },
      { installationId: 910001, githubRepositoryId: 710001, account: "pip-incr" },
    ),
  );
  integrationId = connected.integrationId;
});

afterAll(async () => {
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
  await owner.end({ timeout: 5 });
  await app.sql.end({ timeout: 5 });
  await rm(scratch, { recursive: true, force: true });
});

describe("hybrid by default (FR-3.8)", () => {
  it("creates new integrations in hybrid mode, from the App and from the column default", async () => {
    const [row] = await owner`select sync_mode from repository_integrations where id = ${integrationId}`;
    expect(row?.sync_mode).toBe("hybrid");
    const [column] = await owner`select column_default from information_schema.columns
      where table_name = 'repository_integrations' and column_name = 'sync_mode'`;
    expect(column?.column_default).toMatch(/'hybrid'/);
  });
});

describe("incremental sync (FR-3.16)", () => {
  it("runs as an initial sync while the integration has no synced commit", async () => {
    const report = await runJob("incremental");
    expect(report).toMatchObject({ kind: "initial" });
    expect((await runs()).map((r) => r.kind)).toEqual(["initial"]);
    expect(reads).toEqual(
      expect.arrayContaining(["BACKLOG.md", "docs/architecture.md", "docs/requirements.md"]),
    );
  });

  it("re-reads only the document a push changed", async () => {
    const before = await documents();
    const v2 = await nextVersion((f) =>
      appendFile(join(f, "docs/architecture.md"), "\n## Caching\n\nRedis only for queues.\n"),
    );
    pushTo(v2);

    const report = await runJob("incremental");
    expect(report).toMatchObject({ kind: "incremental", documents: { updated: 1 } });
    // The configuration is always read; of the sources only the changed document.
    expect(reads.sort()).toEqual([".project-sync.yaml", "docs/architecture.md"]);

    const after = await documents();
    const changed = after.find((d) => d.external_id === "docs/architecture.md");
    expect(changed?.content).toContain("Redis only for queues.");
    for (const doc of after.filter((d) => d.external_id !== "docs/architecture.md")) {
      expect(doc).toEqual(before.find((d) => d.external_id === doc.external_id));
    }
    const [, last] = await runs();
    expect(last).toMatchObject({ kind: "incremental", result: "succeeded", commit_sha: report.commit_sha });
  });

  it("reads the task file when it changed and cancels a task that is gone", async () => {
    const v3 = await nextVersion(async (f) => {
      const backlog = join(f, "BACKLOG.md");
      const { readFile } = await import("node:fs/promises");
      const text = await readFile(backlog, "utf8");
      // Drop the last task entry (headings start with "## TASK-").
      const at = text.lastIndexOf("\n## TASK-");
      await writeFile(backlog, text.slice(0, at + 1));
    });
    pushTo(v3);
    const report = await runJob("incremental");
    expect(reads.sort()).toEqual([".project-sync.yaml", "BACKLOG.md"]);
    expect(report.removed?.tasks).toBe(1);
  });

  it("stores a run that reads nothing when the head has not moved", async () => {
    const report = await runJob("incremental");
    expect(reads).toEqual([]);
    expect(report).toMatchObject({ kind: "incremental", documents: { created: 0, updated: 0 } });
    expect((await runs()).at(-1)?.counts).toEqual({ unchanged: true });
  });
});

describe("scheduled consistency pull (FR-3.8, OQ-017)", () => {
  it("queues the integration once per period and applies a change no webhook announced", async () => {
    // A commit lands while webhooks are down: nothing is told.
    const v4 = await nextVersion((f) =>
      appendFile(join(f, "docs/requirements.md"), "\nR-99 Export as CSV.\n"),
    );
    pushTo(v4);

    const queued: { id: string; data: SyncJobData }[] = [];
    const now = new Date("2026-12-25T07:15:00Z");
    const enqueue = async (jobs: typeof queued) => {
      queued.push(...jobs);
    };
    await runConsistencyPulls(app.db, enqueue, { now, organizationIds: [org], log: () => {} });
    expect(queued).toEqual([
      {
        id: `scheduled-${integrationId}-2026-12-25T06-00-00-000Z`,
        data: {
          organization_id: org,
          project_id: project,
          kind: "incremental",
          integration_id: integrationId,
        },
      },
    ]);
    // A pass repeated within the period names the same job, which the queue adds once.
    await runConsistencyPulls(app.db, enqueue, {
      now: new Date("2026-12-25T11:59:00Z"),
      organizationIds: [org],
      log: () => {},
    });
    expect(new Set(queued.map((j) => j.id)).size).toBe(1);

    await runJob(queued[0]?.data.kind ?? "incremental");
    const doc = (await documents()).find((d) => d.external_id === "docs/requirements.md");
    expect(doc?.content).toContain("R-99 Export as CSV.");
  });

  it("leaves out push-mode, pending and paused integrations", async () => {
    const queued: unknown[] = [];
    const enqueue = async (jobs: unknown[]) => {
      queued.push(...jobs);
    };
    for (const [mode, status] of [
      ["push", "active"],
      ["hybrid", "paused"],
      ["pull", "pending"],
    ] as const) {
      await owner`update repository_integrations set sync_mode = ${mode}, status = ${status} where id = ${integrationId}`;
      await runConsistencyPulls(app.db, enqueue, { organizationIds: [org], log: () => {} });
    }
    expect(queued).toEqual([]);
    await owner`update repository_integrations set sync_mode = 'hybrid', status = 'active' where id = ${integrationId}`;
  });
});

describe("push trigger (FR-3.16)", () => {
  it("queues an incremental sync for a push to the default branch, not for another branch", async () => {
    const secret = randomBytes(16).toString("hex");
    const syncJobs: { id: string; data: SyncJob }[] = [];
    const server = buildServer({
      checks: {},
      githubWebhooks: {
        db: app.db,
        secret,
        enqueue: async () => {},
        enqueueSync: async (jobs) => {
          syncJobs.push(...jobs);
        },
      },
    });
    try {
      const sha = (n: number) => n.toString(16).padStart(40, "0");
      const push = (ref: string, after: string) =>
        JSON.stringify({
          ref,
          before: sha(1),
          after,
          forced: false,
          commits: [],
          head_commit: null,
          repository: { id: 710001, full_name: FULL_NAME },
          installation: { id: 910001 },
        });
      for (const [ref, after] of [
        ["refs/heads/main", sha(2)],
        ["refs/heads/feature/x", sha(3)],
      ] as const) {
        const body = push(ref, after);
        const res = await server.inject({
          method: "POST",
          url: "/api/webhooks/github",
          headers: {
            "content-type": "application/json",
            "x-github-event": "push",
            "x-github-delivery": randomUUID(),
            "x-hub-signature-256": sign(body, secret),
          },
          payload: body,
        });
        expect(res.statusCode).toBe(202);
      }
      expect(syncJobs).toEqual([
        {
          id: `incremental-${integrationId}-${sha(2)}`,
          data: {
            organization_id: org,
            project_id: project,
            kind: "incremental",
            integration_id: integrationId,
          },
        },
      ]);
    } finally {
      await server.close();
    }
  });
});
