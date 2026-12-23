// No LLM on sync, at run time (T-103, NFR-3, AC-18). The two fixture repositories go through an initial sync
// and a full resynchronization with every LLM-related environment variable unset and every outbound connection
// refused: only loopback (the test PostgreSQL) is reachable. Sync must succeed and attempt no other connection.
// The static half, the dependency rule `no-llm-on-sync`, is tests/unit/guards/no-llm.test.ts.
import { randomUUID } from "node:crypto";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { createDatabase, getSyncTarget, type TenantContext, withTenant } from "@pip/db";
import {
  folderReader,
  type RepositoryReader,
  runFullResync,
  runInitialSync,
  type SyncReport,
} from "@pip/worker/sync";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

/** Environment variables an LLM client would read. */
const LLM_ENV =
  /^(ANTHROPIC|CLAUDE|OPENAI|AZURE_OPENAI|GEMINI|GOOGLE_GENAI|GOOGLE_API|MISTRAL|COHERE|OLLAMA|LLM)/i;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);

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

/** Outbound connections attempted while the guard was on; each was refused. */
const refused: string[] = [];
const savedEnv: Record<string, string> = {};
const realConnect = net.Socket.prototype.connect;
const realFetch = globalThis.fetch;

function guardNetwork(): void {
  for (const key of Object.keys(process.env)) {
    if (!LLM_ENV.test(key)) continue;
    savedEnv[key] = process.env[key] as string;
    delete process.env[key];
  }
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const first = args[0] as { host?: string; path?: string } | number | string;
    const host = typeof first === "object" && first !== null ? first.host : (args[1] as string | undefined);
    const local = typeof first === "object" && first?.path !== undefined; // a Unix socket
    if (!local && !LOOPBACK.has(host ?? "localhost")) {
      refused.push(`socket ${host}`);
      throw new Error(`outbound connection to ${host} refused by the no-LLM guard`);
    }
    return (realConnect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    refused.push(`fetch ${String(input instanceof Request ? input.url : input)}`);
    throw new Error("fetch refused by the no-LLM guard");
  }) as typeof fetch;
}

function restore(): void {
  net.Socket.prototype.connect = realConnect;
  globalThis.fetch = realFetch;
  Object.assign(process.env, savedEnv);
}

beforeAll(async () => {
  await owner`insert into organizations (id, name, slug) values (${org}, 'no llm', ${`no-llm-${org}`})`;
  await owner`insert into projects (id, organization_id, name) values (${project}, ${org}, 'no llm')`;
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
  restore();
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
});

type Run = typeof runInitialSync | typeof runFullResync;

function sync(run: Run, integrationId: string, reader: RepositoryReader): Promise<SyncReport> {
  return withTenant(app.db, tenant, async (tx) => {
    const target = await getSyncTarget(tx, integrationId);
    if (!target) throw new Error("integration not found");
    return run(tx, target, reader, now);
  });
}

describe("sync of the fixture repositories with no LLM reachable", () => {
  const reports: SyncReport[] = [];
  let llmVarsDuringSync: string[] = [];

  beforeAll(async () => {
    // Open the pool before the guard, as a deployed worker would; then refuse everything but loopback.
    await app.sql`select 1`;
    guardNetwork();
    try {
      llmVarsDuringSync = Object.keys(process.env).filter((key) => LLM_ENV.test(key));
      for (const run of [runInitialSync, runFullResync] as Run[]) {
        reports.push(await sync(run, integrationA, folderReader(`${fixtures}repo-a`)));
        reports.push(await sync(run, integrationB, folderReader(`${fixtures}repo-b`)));
      }
    } finally {
      restore();
    }
  });

  it("runs with every LLM variable unset", () => {
    expect(llmVarsDuringSync).toEqual([]);
    expect(reports).toHaveLength(4);
  });

  it("applies the fixtures' tasks and documents", () => {
    const [initialA] = reports;
    expect(initialA?.tasks).toMatchObject({ applied: 5, failed: 0 });
    expect(initialA?.documents.created).toBeGreaterThan(0);
    expect(reports.every((r) => r.tasks.failed === 0)).toBe(true);
  });

  it("attempts no outbound connection", () => {
    expect(refused).toEqual([]);
  });

  it("records every run as succeeded", async () => {
    const runs = await owner`select kind, result from sync_runs where organization_id = ${org}`;
    expect(runs).toHaveLength(4);
    expect(runs.every((r) => r.result === "succeeded")).toBe(true);
  });
});
