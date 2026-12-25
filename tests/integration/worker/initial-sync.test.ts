// Initial synchronization (T-052, FR-3.15, FR-3.7; OQ-125–OQ-129) against real PostgreSQL (make
// test-integration). The two fixture repositories are connected to one project and read through the folder
// reader (OQ-126); `repo-a` is copied to a scratch folder with one ADR added, since no fixture holds a decision.
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDatabase, getSyncTarget, type TenantContext, withTenant } from "@pip/db";
import { type JobContext, JobRefusedError } from "@pip/worker/runtime";
import {
  createSyncJobHandler,
  folderReader,
  type InitialSyncReport,
  type ReaderCommit,
  type RepositoryReader,
  runInitialSync,
  type SyncJobData,
} from "@pip/worker/sync";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const app = createDatabase(postgres(TEST_APP_URL, { max: 2 }));

const org = randomUUID();
const project = randomUUID();
const repoA = randomUUID();
const repoB = randomUUID();
const integrationA = randomUUID();
const integrationB = randomUUID();
const tenant: TenantContext = { orgId: org, userId: null };

const fixtures = fileURLToPath(new URL("../../fixtures/repos/", import.meta.url));
const now = new Date("2026-12-23T12:00:00Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const sha = (n: number) => n.toString(16).padStart(40, "0");

const commits: ReaderCommit[] = [
  { sha: sha(1), message: "TASK-1 sign-in form", author_name: "Ada", committed_at: daysAgo(2) },
  { sha: sha(2), message: "docs: architecture", author_name: "Ada", committed_at: daysAgo(10) },
  // Older than the 30-day window (OQ-127): not imported.
  { sha: sha(3), message: "initial commit", author_name: "Ada", committed_at: daysAgo(45) },
];
const pullRequests = [
  {
    number: 7,
    title: "TASK-2 Password reset",
    head_branch: "feature/TASK-2",
    base_branch: "main",
    url: "https://github.com/example/repo-a/pull/7",
    created_at: daysAgo(1),
  },
];

const ADR = `# 1. Record architecture decisions

Status: Accepted

## Context

Decisions get lost in chat threads.

## Decision

We record each architecture decision as a Markdown file in docs/adr.

## Consequences

Every decision has a reviewable history.
`;

let scratch: string;
let repoAFolder: string;

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "pip-initial-sync-"));
  repoAFolder = join(scratch, "repo-a");
  await cp(join(fixtures, "repo-a"), repoAFolder, { recursive: true });
  await mkdir(join(repoAFolder, "docs", "adr"));
  await writeFile(join(repoAFolder, "docs", "adr", "0001-record-architecture-decisions.md"), ADR);

  await owner`insert into organizations (id, name, slug) values (${org}, 'initial sync', ${`initial-sync-${org}`})`;
  await owner`insert into projects (id, organization_id, name) values (${project}, ${org}, 'initial sync')`;
  for (const [repo, integration, name] of [
    [repoA, integrationA, "example/repo-a"],
    [repoB, integrationB, "example/repo-b"],
  ] as const) {
    await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
      values (${repo}, ${org}, ${project}, 'github', ${name}, ${`https://github.com/${name}`}, 'main')`;
    await owner`insert into repository_integrations (id, organization_id, project_id, repository_id, adapter_type, adapter_version)
      values (${integration}, ${org}, ${project}, ${repo}, 'markdown', '1.0.0')`;
  }
});

afterAll(async () => {
  for (const table of [
    "sync_runs",
    "task_commits",
    "task_pull_requests",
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
    "dead_letter_events",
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
  await rm(scratch, { recursive: true, force: true });
});

const readerA = () => folderReader(repoAFolder, { committedAt: daysAgo(2), commits, pullRequests });
const readerB = () => folderReader(join(fixtures, "repo-b"), { committedAt: daysAgo(3) });

function sync(integrationId: string, reader: RepositoryReader): Promise<InitialSyncReport> {
  return withTenant(app.db, tenant, async (tx) => {
    const target = await getSyncTarget(tx, integrationId);
    if (!target) throw new Error("integration not found");
    return runInitialSync(tx, target, reader, now);
  });
}

/** Row counts of everything a sync writes, for the project. */
async function counts(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of [
    "tasks",
    "task_versions",
    "project_events",
    "sync_results",
    "documents",
    "document_versions",
    "technical_decisions",
    "commits",
    "pull_requests",
    "pull_request_status_history",
  ]) {
    const [row] = await owner`select count(*)::int as n from ${owner(table)} where organization_id = ${org}`;
    out[table] = row?.n ?? 0;
  }
  return out;
}

describe("initial sync of two repositories into one project", () => {
  let first: { a: InitialSyncReport; b: InitialSyncReport };

  beforeAll(async () => {
    first = { a: await sync(integrationA, readerA()), b: await sync(integrationB, readerB()) };
  });

  it("repo-a: tasks through the configured mapping, each applied through the event processor", async () => {
    expect(first.a.tasks).toMatchObject({ applied: 5, failed: 0, conflict: 0, duplicate: 0 });
    const tasks = await owner`select external_id, status, original_status, source_path, integration_id
      from tasks where project_id = ${project} order by external_id`;
    expect(tasks.map((t) => t.external_id)).toEqual(["TASK-1", "TASK-2", "TASK-3", "TASK-4", "TASK-5"]);
    expect(tasks.every((t) => t.integration_id === integrationA && t.source_path === "BACKLOG.md")).toBe(
      true,
    );
    // TASK-5 `on hold` is unmapped: `todo`, with a warning (OQ-102).
    expect(tasks.find((t) => t.external_id === "TASK-5")).toMatchObject({
      status: "todo",
      original_status: "on hold",
    });
    expect(first.a.diagnostics).toContainEqual(
      expect.objectContaining({ area: "tasks", code: "unmapped_status", severity: "warning" }),
    );
    const events = await owner`select e.event_type, e.source_type, r.result from project_events e
      join sync_results r on r.event_id = e.id where e.integration_id = ${integrationA}`;
    expect(events).toHaveLength(5);
    expect(events.every((e) => e.event_type === "task.created" && e.result === "applied")).toBe(true);
  });

  it("repo-a: documents from the configured paths, with origin, source and blob sha", async () => {
    expect(first.a.documents).toEqual({ created: 3, updated: 0, unchanged: 0 });
    const docs = await owner`select external_id, type, origin, source_commit, metadata from documents
      where integration_id = ${integrationA} order by external_id`;
    expect(docs.map((d) => [d.external_id, d.type])).toEqual([
      ["CLAUDE.md", "agent_instructions"],
      ["docs/architecture.md", "architecture"],
      ["docs/requirements.md", "requirements"],
    ]);
    expect(docs.every((d) => d.origin === "repository" && d.source_commit === first.a.commit_sha)).toBe(true);
    expect(docs.every((d) => /^[0-9a-f]{40}$/.test(d.metadata.blob_sha))).toBe(true);
  });

  it("repo-a: the ADR becomes a technical decision", async () => {
    expect(first.a.decisions).toEqual({ created: 1, updated: 0, unchanged: 0 });
    const [decision] = await owner`select * from technical_decisions where integration_id = ${integrationA}`;
    expect(decision).toMatchObject({
      external_id: "docs/adr/0001-record-architecture-decisions.md",
      title: "1. Record architecture decisions",
      origin: "repository",
      source_commit: first.a.commit_sha,
    });
    expect(decision?.decision).toContain("Markdown file in docs/adr");
    expect(decision?.blob_sha).toMatch(/^[0-9a-f]{40}$/);
  });

  it("repo-a: recent commits of the default branch and open pull requests", async () => {
    expect(first.a.commits).toBe(2);
    expect(first.a.pull_requests).toBe(1);
    const shas = await owner`select sha, branch from commits where repository_id = ${repoA} order by sha`;
    expect(shas).toEqual([
      { sha: sha(1), branch: "main" },
      { sha: sha(2), branch: "main" },
    ]);
    const history = await owner`select h.action, h.status from pull_request_status_history h
      join pull_requests p on p.id = h.pull_request_id where p.repository_id = ${repoA} and p.number = 7`;
    expect(history).toEqual([{ action: "opened", status: "open" }]);
  });

  it("repo-a: the id pattern is kept on the integration and links the synced activity to its tasks (T-043)", async () => {
    const [integration] = await owner`select configuration->>'task_id_pattern' as pattern
      from repository_integrations where repository_id = ${repoA}`;
    expect(integration?.pattern).toBe("TASK-\\d+");
    const commitLinks = await owner`select c.sha, t.external_id, l.source from task_commits l
      join commits c on c.id = l.commit_id join tasks t on t.id = l.task_id where c.repository_id = ${repoA}`;
    expect(commitLinks).toEqual([{ sha: sha(1), external_id: "TASK-1", source: "message" }]);
    const pullLinks = await owner`select p.number, t.external_id, l.source from task_pull_requests l
      join pull_requests p on p.id = l.pull_request_id join tasks t on t.id = l.task_id
      where p.repository_id = ${repoA}`;
    expect(pullLinks).toEqual([{ number: 7, external_id: "TASK-2", source: "branch" }]);
    // Repository B has no configuration: no pattern, nothing linked by convention.
    const [b] = await owner`select configuration ? 'task_id_pattern' as has from repository_integrations
      where repository_id = ${repoB}`;
    expect(b?.has).toBe(false);
  });

  it("repo-b: no configuration, so documents by convention and TASKS.md only reported", async () => {
    expect(first.b.tasks).toMatchObject({ applied: 0, duplicate: 0 });
    expect(first.b.task_sources).toEqual([{ path: "TASKS.md", configured: false }]);
    const docs = await owner`select external_id, type from documents where integration_id = ${integrationB}
      order by external_id`;
    expect(docs.map((d) => [d.external_id, d.type])).toEqual([
      ["AGENTS.md", "agent_instructions"],
      ["documentation/specifications.md", "specification"],
      ["documentation/system-design.md", "architecture"],
    ]);
  });

  it("both: synchronized = integration and repository active with last_synced_at (OQ-125)", async () => {
    const rows = await owner`select r.integration_status, r.last_synced_at, i.status from repositories r
      join repository_integrations i on i.repository_id = r.id where r.project_id = ${project}`;
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({ integration_status: "active", status: "active" });
      expect(row.last_synced_at).toEqual(now);
    }
  });

  it("is idempotent: a second run changes nothing", async () => {
    const before = await counts();
    const [decisionBefore] =
      await owner`select updated_at from technical_decisions where integration_id = ${integrationA}`;

    const a = await sync(integrationA, readerA());
    const b = await sync(integrationB, readerB());

    expect(await counts()).toEqual(before);
    expect(a.tasks).toEqual({ applied: 0, skipped: 0, conflict: 0, failed: 0, duplicate: 5 });
    expect(a.documents).toEqual({ created: 0, updated: 0, unchanged: 3 });
    expect(a.decisions).toEqual({ created: 0, updated: 0, unchanged: 1 });
    expect([a.commits, a.pull_requests, b.commits, b.pull_requests]).toEqual([0, 0, 0, 0]);
    expect(b.documents).toEqual({ created: 0, updated: 0, unchanged: 3 });
    const [decisionAfter] =
      await owner`select updated_at from technical_decisions where integration_id = ${integrationA}`;
    expect(decisionAfter?.updated_at).toEqual(decisionBefore?.updated_at);
  });

  it("a changed document file is read again and gets a new version", async () => {
    await writeFile(join(repoAFolder, "docs", "architecture.md"), "# Architecture\n\nRewritten.\n");
    const report = await sync(integrationA, readerA());
    expect(report.documents).toEqual({ created: 0, updated: 1, unchanged: 2 });
    const [doc] = await owner`select version, content from documents
      where integration_id = ${integrationA} and external_id = 'docs/architecture.md'`;
    expect(doc).toMatchObject({ version: 2, content: "# Architecture\n\nRewritten.\n" });
  });
});

describe("sync job handler", () => {
  const run = (data: Partial<SyncJobData>, readerFor = () => readerB()) =>
    withTenant(app.db, tenant, (tx) =>
      createSyncJobHandler(readerFor, () => {})({
        job: { data: { organization_id: org, kind: "initial", ...data } },
        tenant,
        tx,
      } as unknown as JobContext<SyncJobData>),
    );

  it("refuses an unknown integration", async () => {
    await expect(run({ integration_id: randomUUID() })).rejects.toBeInstanceOf(JobRefusedError);
    await expect(run({ integration_id: "nope" })).rejects.toBeInstanceOf(JobRefusedError);
  });

  it("leaves a paused integration alone", async () => {
    await owner`update repository_integrations set status = 'paused' where id = ${integrationB}`;
    try {
      let opened = false;
      const result = await run({ integration_id: integrationB }, () => {
        opened = true;
        return readerB();
      });
      expect(result).toEqual({ skipped: "integration_paused" });
      expect(opened).toBe(false);
    } finally {
      await owner`update repository_integrations set status = 'active' where id = ${integrationB}`;
    }
  });

  it("runs the initial sync through the provider's reader", async () => {
    const report = (await run({ integration_id: integrationB })) as InitialSyncReport;
    expect(report.integration_id).toBe(integrationB);
    expect(report.documents.unchanged).toBe(3);
  });
});
