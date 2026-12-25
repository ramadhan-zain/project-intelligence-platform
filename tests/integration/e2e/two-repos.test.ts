// Two repositories, one project, end to end (T-102, FR-1.7, AC-1, AC-2) against real PostgreSQL and the GitHub mock
// (T-045): a manager registers `repo-a` and `repo-b` through the REST API, the App's installation webhook connects
// both, their initial syncs read them through the GitHub reader, and the task board and the document list show
// both repositories' records in canonical form, each read with its own conventions. `repo-a` is configured
// (`.project-sync.yaml`, heading entries); `repo-b` is copied with a configuration of its own added (checklist
// lines, its own status words), since the fixture itself carries none (fixtures README: add, never edit).
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AuthConfig, buildServer, CaptureMailer, type SyncJob } from "@pip/api/server";
import { createDatabase, createSql, withTenant } from "@pip/db";
import { githubReaderFactory } from "@pip/worker/providers/github";
import type { JobContext } from "@pip/worker/runtime";
import { createSyncJobHandler, type SyncJobData } from "@pip/worker/sync";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGithubMock, type GithubMock } from "../../../tools/github_mock/src/server.js";
import { FIXTURES_DIR, sign } from "../../../tools/github_mock/src/webhook.js";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = createSql(TEST_OWNER_URL);
const appSql = createSql(TEST_APP_URL);
const { db } = createDatabase(appSql);
const fixtures = fileURLToPath(new URL("../../fixtures/repos/", import.meta.url));
const SECRET = randomBytes(16).toString("hex");
// An owner of its own, so other files' webhooks for `pip-sample/*` never reach this test's organization (and back).
const OWNER = `pip-2r-${randomUUID().slice(0, 8)}`;
const REPO_A = `${OWNER}/repo-a`;
const REPO_B = `${OWNER}/repo-b`;

const config: AuthConfig = {
  secret: randomBytes(32).toString("hex"),
  publicUrl: "http://localhost:3000",
  secureCookies: false,
  rateLimit: { windowSeconds: 60, max: 1000 },
};

/** repo-b's own conventions: checklist lines with status words after the dash (OQ-120 `title: line`). */
const REPO_B_CONFIG = `version: 1
platform:
  project_id: fixture-project
  integration_id: fixture-integration-b
repository:
  name: repo-b
  default_branch: main
tasks:
  source: markdown
  path: TASKS.md
  mapping:
    id_pattern: "WEB-\\\\d+"
    title: line
    status:
      Shipped: done
      Doing: in_progress
      Waiting for review: in_review
      Not started: todo
      Dropped: cancelled
`;

const syncJobs: { id: string; data: SyncJob }[] = [];
let app: FastifyInstance;
let webhookUrl: string;
let mock: GithubMock;
let mockUrl: string;
let scratch: string;
let cookie: string;
let orgId: string;
let projectId: string;

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "pip-two-repos-"));
  const repoB = join(scratch, "repo-b");
  await cp(join(fixtures, "repo-b"), repoB, { recursive: true });
  await writeFile(join(repoB, ".project-sync.yaml"), REPO_B_CONFIG);
  mock = createGithubMock({
    [REPO_A]: { folder: join(fixtures, "repo-a"), id: 700001 },
    [REPO_B]: { folder: repoB, id: 700002 },
  });
  mockUrl = await mock.listen(0);

  await owner`delete from auth_rate_limits`;
  app = buildServer({
    checks: {},
    auth: { db, config, mailer: new CaptureMailer({ log: () => {} }) },
    githubWebhooks: {
      db,
      secret: SECRET,
      enqueue: async () => {},
      enqueueSync: async (jobs) => {
        syncJobs.push(...jobs);
      },
    },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  webhookUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/webhooks/github`;
});

afterAll(async () => {
  await app.close();
  await mock.close();
  if (orgId) {
    for (const table of [
      "sync_runs",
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
    ]) {
      await owner`delete from ${owner(table)} where organization_id = ${orgId}`;
    }
  }
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
  await rm(scratch, { recursive: true, force: true });
});

type Method = "GET" | "POST";
const call = (method: Method, url: string, payload?: object) =>
  app.inject({ method, url, cookies: { pip_session: cookie }, ...(payload ? { payload } : {}) });

describe("two repositories in one project (T-102)", () => {
  it("connects and synchronizes repo-a and repo-b through the webhook, the mock and the GitHub reader", async () => {
    const signUp = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up",
      payload: {
        name: "Pia Manager",
        email: `two-repos-${randomUUID()}@example.test`,
        password: "correct horse battery",
        organization_name: `Two repos ${randomUUID().slice(0, 8)}`,
      },
    });
    expect(signUp.statusCode).toBe(201);
    cookie = signUp.cookies.find((c) => c.name === "pip_session")?.value as string;
    orgId = signUp.json().memberships[0].organization.id;
    const project = await call("POST", "/api/projects", { organization_id: orgId, name: "Sample product" });
    expect(project.statusCode).toBe(201);
    projectId = project.json().id;
    for (const name of [REPO_A, REPO_B]) {
      const res = await call("POST", `/api/projects/${projectId}/repositories`, {
        provider: "github",
        external_id: name,
      });
      expect(res.statusCode, name).toBe(201);
    }

    // The documented fixture, for this test's owner.
    const body = readFileSync(join(FIXTURES_DIR, "installation_repositories.added.json"), "utf8").replaceAll(
      "pip-sample/",
      `${OWNER}/`,
    );
    const installed = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "installation_repositories",
        "x-github-delivery": randomUUID(),
        "x-hub-signature-256": sign(body, SECRET),
      },
      body,
    });
    expect(installed.status).toBe(202);
    const mine = syncJobs.filter((j) => j.data.organization_id === orgId);
    expect(mine.map((j) => j.data.kind)).toEqual(["initial", "initial"]);

    const handler = createSyncJobHandler(githubReaderFactory({ apiUrl: mockUrl }), () => {});
    for (const { data } of mine) {
      const tenant = { orgId, userId: null };
      await withTenant(db, tenant, (tx) =>
        handler({ job: { data }, tenant, tx } as unknown as JobContext<SyncJobData>),
      );
    }

    const repos = await call("GET", `/api/projects/${projectId}/repositories`);
    expect(
      repos
        .json()
        .items.map((r: { name: string; integration_status: string }) => [r.name, r.integration_status]),
    ).toEqual([
      ["repo-a", "active"],
      ["repo-b", "active"],
    ]);
  });

  it("shows tasks of both on the task board, each mapped to canonical statuses by its own convention (AC-2)", async () => {
    const res = await call("GET", `/api/projects/${projectId}/tasks?limit=100&sort=title`);
    expect(res.statusCode).toBe(200);
    const tasks = (
      res.json().items as {
        external_id: string;
        status: string;
        original_status: string;
        source: { type: string; repository: { name: string } };
      }[]
    )
      .map((t) => [t.source.repository.name, t.external_id, t.status, t.original_status])
      .sort((a, b) => String(a[1]).localeCompare(String(b[1]), "en", { numeric: true }));
    expect(tasks).toEqual([
      ["repo-a", "TASK-1", "done", "completed"],
      ["repo-a", "TASK-2", "in_progress", "in_progress"],
      ["repo-a", "TASK-3", "todo", "pending"],
      ["repo-a", "TASK-4", "blocked", "blocked"],
      // Unmapped status: `todo` with a warning (OQ-102).
      ["repo-a", "TASK-5", "todo", "on hold"],
      ["repo-b", "WEB-10", "done", "Shipped"],
      ["repo-b", "WEB-11", "in_progress", "Doing"],
      ["repo-b", "WEB-12", "in_review", "Waiting for review"],
      ["repo-b", "WEB-13", "todo", "Not started"],
      ["repo-b", "WEB-14", "cancelled", "Dropped"],
    ]);

    // The board's per-repository columns count both (R-11).
    const counts = await call("GET", `/api/projects/${projectId}/tasks/counts?group_by=repository`);
    expect(
      counts
        .json()
        .items.map((c: { label: string; count: number }) => [c.label, c.count])
        .sort(),
    ).toEqual([
      ["repo-a", 5],
      ["repo-b", 5],
    ]);
    // Filtering by status crosses both repositories.
    const done = await call("GET", `/api/projects/${projectId}/tasks?status=done`);
    expect(
      done
        .json()
        .items.map((t: { external_id: string }) => t.external_id)
        .sort(),
    ).toEqual(["TASK-1", "WEB-10"]);
  });

  it("lists documents of both, read through configured paths (repo-a) and conventions (repo-b) (AC-4)", async () => {
    const res = await call("GET", `/api/projects/${projectId}/documents?limit=100`);
    expect(res.statusCode).toBe(200);
    const docs = (
      res.json().items as {
        type: string;
        origin: string;
        source_path: string;
        repository: { name: string };
      }[]
    )
      .map((d) => [d.repository.name, d.source_path, d.type, d.origin])
      .sort();
    expect(docs).toEqual([
      ["repo-a", "CLAUDE.md", "agent_instructions", "repository"],
      ["repo-a", "docs/architecture.md", "architecture", "repository"],
      ["repo-a", "docs/requirements.md", "requirements", "repository"],
      ["repo-b", "AGENTS.md", "agent_instructions", "repository"],
      ["repo-b", "documentation/specifications.md", "specification", "repository"],
      ["repo-b", "documentation/system-design.md", "architecture", "repository"],
    ]);
  });
});
