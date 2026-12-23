// pip-sync against the real intake (T-049, FR-8.6, FR-3.6, OQ-022): the API listens on a local port over real
// PostgreSQL with a fake queue; the CLI runs as a separate process, as the documented Claude Code hook runs it
// (docs/integrations/claude-code.md), and its events are stored once, as sent.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { buildServer, type EventJob } from "@pip/api/server";
import { createDatabase, createIntegrationToken, createSql, withTenant } from "@pip/db";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = createSql(TEST_OWNER_URL);
const appSql = createSql(TEST_APP_URL);
const { db } = createDatabase(appSql);

const org = randomUUID();
const user = randomUUID();
const project = randomUUID();
const repository = randomUUID();
const integration = randomUUID();
const jobs: EventJob[] = [];
let token: string;
let app: FastifyInstance;
let url: string;

beforeAll(async () => {
  await owner`insert into users (id, email, name) values (${user}, ${`${user}@example.test`}, 'cli')`;
  await owner`insert into organizations (id, name, slug) values (${org}, 'cli', ${`cli-${org}`})`;
  await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${org}, ${user}, 'owner', 'active')`;
  await owner`insert into projects (id, organization_id, name) values (${project}, ${org}, 'cli')`;
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
    values (${repository}, ${org}, ${project}, 'github', 'acme/cli', 'https://github.com/acme/cli', 'main')`;
  await owner`insert into repository_integrations
      (id, organization_id, project_id, repository_id, adapter_type, adapter_version, status)
    values (${integration}, ${org}, ${project}, ${repository}, 'markdown', '1.0.0', 'active')`;
  const issued = await withTenant(db, { orgId: org, userId: user }, (tx) =>
    createIntegrationToken(tx, { organizationId: org, projectId: project, integrationId: integration }),
  );
  token = issued.token.reveal();
  app = buildServer({ checks: {}, intake: { db, enqueue: async (added) => void jobs.push(...added) } });
  await app.listen({ host: "127.0.0.1", port: 0 });
  url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app.close();
  for (const table of [
    "project_events",
    "integration_tokens",
    "audit_log",
    "repository_integrations",
    "repositories",
    "projects",
    "organization_members",
  ]) {
    await owner`delete from ${owner(table)} where organization_id = ${org}`;
  }
  await owner`delete from organizations where id = ${org}`;
  await owner`delete from users where id = ${user}`;
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

/** Runs the CLI from source in its own process, as `pip-sync …` would run. */
function pipSync(
  args: string[],
  stdin = "",
  extraEnv: Record<string, string> = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--conditions=source", "--import", "tsx", "packages/cli/src/bin.ts", ...args],
      {
        env: {
          PATH: process.env.PATH,
          PIP_URL: url,
          PIP_TOKEN: token,
          PIP_ORGANIZATION_ID: org,
          PIP_PROJECT_ID: project,
          PIP_REPOSITORY_ID: repository,
          ...extraEnv,
        },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(stdin);
  });
}

const stored = (eventId: string) =>
  owner`select event_type, source_type, source_name, entity_type, entity_external_id, payload, repository_id
    from project_events where organization_id = ${org} and external_event_id = ${eventId}`;

describe("pip-sync against the intake", () => {
  it("publish-progress is stored and queued once; a resend is a duplicate", { timeout: 30_000 }, async () => {
    const args = [
      "publish-progress",
      "--task",
      "TASK-1",
      "--summary",
      "Form done",
      "--event-id",
      "cli-progress-1",
    ];
    const first = await pipSync(args);
    expect(first).toMatchObject({ code: 0, stdout: "progress.published cli-progress-1: accepted\n" });
    const second = await pipSync(args);
    expect(second).toMatchObject({ code: 0, stdout: "progress.published cli-progress-1: already sent\n" });

    const rows = await stored("cli-progress-1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      event_type: "progress.published",
      source_type: "cli",
      source_name: "pip-sync",
      entity_type: "task",
      entity_external_id: "TASK-1",
      repository_id: repository,
      payload: { task_external_id: "TASK-1", summary: "Form done" },
    });
    expect(jobs.filter((j) => j.organization_id === org)).toHaveLength(1);
  });

  it("the Claude Code hook publishes agent progress with nothing from the tool call", {
    timeout: 30_000,
  }, async () => {
    const hookEvent = {
      session_id: "s-1",
      cwd: "/home/dev/repo",
      hook_event_name: "PostToolUse",
      tool_name: "Write",
      tool_input: { file_path: "src/keys.ts", content: "export const greeting = 'do-not-send';" },
    };
    const run = await pipSync(["hook", "--event-id", "cli-hook-1"], JSON.stringify(hookEvent), {
      PIP_TASK: "TASK-2",
    });
    expect(run.code).toBe(0);
    const [row] = await stored("cli-hook-1");
    expect(row).toMatchObject({
      event_type: "progress.published",
      source_type: "agent",
      source_name: "claude-code",
      payload: { task_external_id: "TASK-2", summary: "Claude Code PostToolUse: Write" },
    });
    expect(JSON.stringify(row)).not.toMatch(/do-not-send|keys\.ts|home\/dev/);
  });

  it("a revoked or wrong token is refused without retries", { timeout: 30_000 }, async () => {
    const run = await pipSync(["publish-progress", "--summary", "x"], "", { PIP_TOKEN: "pit_bad" });
    expect(run.code).toBe(1);
    expect(run.stderr).toMatch(/refused: 401 unauthenticated/);
  });
});
