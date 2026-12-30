// GitHub Issues as a task source (T-096, FR-13.1, FR-3.10; OQ-174) against real PostgreSQL: labels and state map to
// a canonical status with the source value kept; one project holds a repository with Markdown tasks and one whose
// tasks are its GitHub issues, side by side; an issue changed without a commit is read by the next incremental
// sync; one gone from GitHub is deleted on a full resync; the `issues` webhook queues that sync.
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildServer, type SyncJob } from "@pip/api/server";
import { createDatabase, createSql, withTenant } from "@pip/db";
import { issuesToTasks, type SourceIssue } from "@pip/worker/adapters/github-issues";
import { githubReader } from "@pip/worker/providers/github";
import type { JobContext } from "@pip/worker/runtime";
import { createSyncJobHandler, folderReader, type SyncJobData, type SyncReport } from "@pip/worker/sync";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sign } from "../../../tools/github_mock/src/webhook.js";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = createSql(TEST_OWNER_URL);
const appSql = createSql(TEST_APP_URL);
const { db } = createDatabase(appSql);
const REPO_A = fileURLToPath(new URL("../../fixtures/repos/repo-a/", import.meta.url));

const org = randomUUID();
const project = randomUUID();
const markdownRepo = randomUUID();
const issuesRepo = randomUUID();
let markdownIntegration: string;
let issuesIntegration: string;
let issuesDir: string;

const CONFIG = `version: 1
platform:
  project_id: fixture-project
  integration_id: fixture-integration-issues
repository:
  name: tracker
  default_branch: main
tasks:
  source: github_issues
  mapping:
    status:
      "status: doing": in_progress
      "status: review": in_review
      "status: blocked": blocked
      not_planned: cancelled
`;

/** GitHub's `GET /repos/:owner/:repo/issues?state=all` items; the list holds pull requests too. */
let apiIssues: Record<string, unknown>[] = [];
const issue = (n: number, extra: Record<string, unknown>) => ({
  number: n,
  title: `Issue ${n}`,
  body: `Body of ${n}`,
  state: "open",
  state_reason: null,
  labels: [],
  assignees: [],
  html_url: `https://github.com/acme/tracker/issues/${n}`,
  updated_at: "2026-12-20T10:00:00Z",
  ...extra,
});

/** The GitHub REST double the issues are read from; files come from the folder. */
const issuesApi = async (url: string | URL | Request) => {
  const u = new URL(url instanceof Request ? url.url : url);
  if (!u.pathname.endsWith("/issues")) return new Response("{}", { status: 404 });
  const page = Number(u.searchParams.get("page"));
  return new Response(JSON.stringify(page === 1 ? apiIssues : []), {
    headers: { "content-type": "application/json" },
  });
};

const readerFor = ({ externalId }: { externalId: string }) => {
  if (externalId === "acme/backlog") return folderReader(REPO_A, { committedAt: "2026-12-20T09:00:00.000Z" });
  const files = folderReader(issuesDir, { committedAt: "2026-12-20T09:00:00.000Z" });
  const api = githubReader({ apiUrl: "https://api.github.test", fullName: externalId, fetch: issuesApi });
  return { ...files, listIssues: api.listIssues };
};

async function sync(integrationId: string, kind: "initial" | "incremental" | "full"): Promise<SyncReport> {
  const handler = createSyncJobHandler(readerFor, () => {});
  return withTenant(db, { orgId: org, userId: null }, (tx) =>
    handler({
      job: { data: { organization_id: org, kind, integration_id: integrationId } },
      tenant: { orgId: org, userId: null },
      tx,
    } as unknown as JobContext<SyncJobData>),
  ) as Promise<SyncReport>;
}

const tasksOf = (integrationId: string) =>
  owner`select external_id, title, status, original_status, type, priority, labels, source_url
    from tasks where integration_id = ${integrationId} order by external_id`;

beforeAll(async () => {
  issuesDir = await mkdtemp(join(tmpdir(), "pip-issues-"));
  await writeFile(join(issuesDir, ".project-sync.yaml"), CONFIG);
  await writeFile(join(issuesDir, "README.md"), "# Tracker\n\nIts tasks are its issues.\n");

  await owner`insert into organizations (id, name, slug) values (${org}, 'issues', ${`issues-${org}`})`;
  await owner`insert into projects (id, organization_id, name) values (${project}, ${org}, 'mixed')`;
  const ids: string[] = [];
  for (const [id, name] of [
    [markdownRepo, "acme/backlog"],
    [issuesRepo, "acme/tracker"],
  ] as const) {
    await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
      values (${id}, ${org}, ${project}, 'github', ${name}, ${`https://github.com/${name}`}, 'main')`;
    const [row] = await owner`insert into repository_integrations (organization_id, project_id, repository_id,
        adapter_type, adapter_version, configuration, sync_mode, status)
      values (${org}, ${project}, ${id}, 'github', '1.0.0', '{}', 'hybrid', 'pending') returning id`;
    ids.push(row?.id as string);
  }
  [markdownIntegration, issuesIntegration] = ids as [string, string];
});

afterAll(async () => {
  for (const table of [
    "task_versions",
    "sync_conflicts",
    "sync_results",
    "tasks",
    "technical_decisions",
    "document_versions",
    "documents",
    "commits",
    "pull_requests",
    "sync_runs",
    "project_events",
    "repository_integrations",
    "repositories",
    "audit_log",
    "projects",
  ]) {
    await owner`delete from ${owner(table)} where organization_id = ${org}`;
  }
  await owner`delete from organizations where id = ${org}`;
  await rm(issuesDir, { recursive: true, force: true });
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

describe("mapping (FR-3.10)", () => {
  const source = (n: number, extra: Partial<SourceIssue>): SourceIssue => ({
    number: n,
    title: `Issue ${n}`,
    body: null,
    state: "open",
    state_reason: null,
    labels: [],
    assignee: null,
    url: `https://github.com/acme/tracker/issues/${n}`,
    updated_at: "2026-12-20T10:00:00.000Z",
    ...extra,
  });
  const status = { "status: doing": "in_progress", "Status: Review": "in_review", closed: "done" };

  it("maps a status label, else the state, keeping the value that decided", () => {
    const { tasks, diagnostics } = issuesToTasks({
      status,
      issues: [
        source(1, { labels: ["bug", "status: doing", "priority: high"] }),
        source(2, { labels: ["status: review"] }),
        source(3, { labels: ["blocked"] }),
        source(4, { labels: ["needs-triage"] }),
        source(5, { state: "closed", state_reason: "completed", labels: ["status: doing"] }),
        source(6, { state: "closed", state_reason: "not_planned" }),
      ],
    });
    expect(diagnostics).toEqual([]);
    expect(tasks.map((t) => [t.external_id, t.status, t.original_status])).toEqual([
      ["#1", "in_progress", "status: doing"],
      ["#2", "in_review", "status: review"],
      // A label that names a canonical status needs no mapping.
      ["#3", "blocked", "blocked"],
      // No status label: the state; an unrelated label warns of nothing.
      ["#4", "todo", "open"],
      // Closed wins over a stale label.
      ["#5", "done", "closed"],
      ["#6", "cancelled", "not_planned"],
    ]);
    expect(tasks[0]).toMatchObject({
      type: "bug",
      priority: "high",
      labels: ["bug", "status: doing", "priority: high"],
      source: { type: "github_issues", reference: "#1", url: "https://github.com/acme/tracker/issues/1" },
    });
    expect(tasks[3]).toMatchObject({ type: "task", priority: null });
  });

  it("refuses a mapping to an unknown status", () => {
    const result = issuesToTasks({ status: { "status: doing": "doing-it" }, issues: [source(1, {})] });
    expect(result.tasks).toEqual([]);
    expect(result.diagnostics[0]).toMatchObject({ code: "invalid_mapping", severity: "error" });
  });
});

describe("a mixed project (FR-13.1)", () => {
  it("syncs Markdown tasks from one repository and GitHub issues from the other", async () => {
    apiIssues = [
      issue(1, {
        labels: [{ name: "status: doing" }, { name: "bug" }],
        assignees: [{ login: "sample-dev" }],
      }),
      issue(2, { state: "closed", state_reason: "completed" }),
      issue(3, { labels: [{ name: "status: blocked" }] }),
      // A pull request in the issues list is not a task.
      issue(4, { pull_request: { url: "https://api.github.com/repos/acme/tracker/pulls/4" } }),
    ];
    const markdown = await sync(markdownIntegration, "initial");
    const issues = await sync(issuesIntegration, "initial");
    // The Markdown fixture carries one deliberate warning (an unmapped status); nothing failed.
    expect(markdown.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(issues).toMatchObject({ diagnostics: [], tasks: { applied: 3 } });

    const fromMarkdown = await tasksOf(markdownIntegration);
    expect(fromMarkdown.length).toBeGreaterThan(0);
    expect(fromMarkdown.every((t) => /^TASK-\d+$/.test(t.external_id))).toBe(true);

    expect(await tasksOf(issuesIntegration)).toEqual([
      expect.objectContaining({
        external_id: "#1",
        title: "Issue 1",
        status: "in_progress",
        original_status: "status: doing",
        type: "bug",
        labels: ["status: doing", "bug"],
        source_url: "https://github.com/acme/tracker/issues/1",
      }),
      expect.objectContaining({ external_id: "#2", status: "done", original_status: "closed" }),
      expect.objectContaining({ external_id: "#3", status: "blocked", original_status: "status: blocked" }),
    ]);
    // Each repository's tasks stay its own: the same project, two sources, two id patterns.
    const patterns =
      await owner`select id, configuration->>'task_id_pattern' as task_id_pattern from repository_integrations
      where organization_id = ${org} order by id = ${markdownIntegration} desc`;
    expect(patterns.map((p) => p.task_id_pattern)).toEqual(["TASK-\\d+", "#\\d+"]);
    const [{ n }] = (await owner`select count(distinct integration_id)::int as n from tasks
      where project_id = ${project}`) as [{ n: number }];
    expect(n).toBe(2);
  });

  it("reads an issue changed without a commit on the next incremental sync, as a new version", async () => {
    apiIssues = [
      issue(1, {
        labels: [{ name: "status: review" }, { name: "bug" }],
        updated_at: "2026-12-21T08:00:00Z",
      }),
      issue(2, { state: "closed", state_reason: "completed" }),
      issue(3, { labels: [{ name: "status: blocked" }] }),
    ];
    const report = await sync(issuesIntegration, "incremental");
    expect(report).toMatchObject({ kind: "incremental", tasks: { applied: 1, duplicate: 2 } });
    const [first] = await tasksOf(issuesIntegration);
    expect(first).toMatchObject({ status: "in_review", original_status: "status: review" });
    const versions = await owner`select v.version from task_versions v join tasks t on t.id = v.task_id
      where t.integration_id = ${issuesIntegration} and t.external_id = '#1' order by v.version`;
    expect(versions.map((v) => v.version)).toEqual([1, 2]);
  });

  it("cancels the task of an issue gone from GitHub on a full resync (OQ-114)", async () => {
    apiIssues = apiIssues.filter((i) => i.number !== 3);
    const report = await sync(issuesIntegration, "full");
    expect(report).toMatchObject({ removed: { tasks: 1 } });
    const gone = (await tasksOf(issuesIntegration)).find((t) => t.external_id === "#3");
    expect(gone).toMatchObject({ status: "cancelled" });
    // The Markdown repository's tasks are untouched.
    const before = (await tasksOf(markdownIntegration)).map((t) => t.status);
    expect(before.filter((st) => st === "cancelled")).toHaveLength(0);
  });
});

describe("the issues webhook (OQ-174)", () => {
  it("queues an incremental sync of the repository's integration, once per delivery", async () => {
    const secret = randomBytes(16).toString("hex");
    const jobs: { id: string; data: SyncJob }[] = [];
    const app = buildServer({
      checks: {},
      githubWebhooks: {
        db,
        secret,
        enqueue: async () => {},
        enqueueSync: async (queued) => {
          jobs.push(...queued);
        },
      },
    });
    try {
      const body = JSON.stringify({
        action: "labeled",
        issue: { number: 1 },
        repository: { full_name: "acme/tracker" },
      });
      const delivery = randomUUID();
      const res = await app.inject({
        method: "POST",
        url: "/api/webhooks/github",
        headers: {
          "content-type": "application/json",
          "x-github-event": "issues",
          "x-github-delivery": delivery,
          "x-hub-signature-256": sign(body, secret),
        },
        payload: body,
      });
      expect(res.statusCode).toBe(202);
      expect(res.json()).toMatchObject({ result: "stored" });
      expect(jobs.filter((j) => j.data.organization_id === org)).toEqual([
        {
          id: `issues-${issuesIntegration}-${delivery}`,
          data: {
            organization_id: org,
            project_id: project,
            kind: "incremental",
            integration_id: issuesIntegration,
          },
        },
      ]);
    } finally {
      await app.close();
    }
  });
});
