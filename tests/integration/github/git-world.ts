// Shared harness of the git processor tests (T-041, T-042): one organization with the two sample repositories
// under an owner of its own (so other files' `pip-sample/*` webhooks never reach it), their GitHub integrations
// connected, the webhook route, and the event processor run on what intake stored.
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { buildServer, type EventJob, type SyncJob } from "@pip/api/server";
import { createDatabase, createSql, getProjectEvent, type ProjectEvent, withTenant } from "@pip/db";
import { type ProcessorPorts, processEvent } from "@pip/worker/processors";
import type { FastifyInstance } from "fastify";
import { FIXTURES_DIR, loadManifest, sign } from "../../../tools/github_mock/src/webhook.js";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

export interface GitWorld {
  owner: ReturnType<typeof createSql>;
  org: string;
  project: string;
  repoA: string;
  repoB: string;
  /** Event jobs intake queued for this organization, in order. */
  events: EventJob[];
  syncJobs: { id: string; data: SyncJob }[];
  /** Posts a fixture (its repository renamed to this world's owner), signed; `edit` may change the body. */
  send(
    fixture: string,
    options?: { delivery?: string; edit?: (body: Record<string, unknown>) => void },
  ): Promise<Record<string, unknown>>;
  /** Processes the queued jobs not processed yet, in queue order, each in its own tenant transaction. */
  drain(ports?: ProcessorPorts): Promise<{ event: ProjectEvent; result: string; reason: string | null }[]>;
  close(): Promise<void>;
}

const TABLES = [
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
  "sync_results",
  "project_events",
  "repository_integrations",
  "repositories",
  "audit_log",
  "projects",
];

export async function createGitWorld(
  label: string,
  options: { enqueueFails?: () => boolean } = {},
): Promise<GitWorld> {
  const owner = createSql(TEST_OWNER_URL);
  const appSql = createSql(TEST_APP_URL);
  const { db } = createDatabase(appSql);
  const secret = randomBytes(16).toString("hex");
  const ghOwner = `pip-${label}-${randomUUID().slice(0, 8)}`;
  const org = randomUUID();
  const project = randomUUID();
  const repoA = randomUUID();
  const repoB = randomUUID();
  const events: EventJob[] = [];
  const syncJobs: { id: string; data: SyncJob }[] = [];
  let processed = 0;

  const app: FastifyInstance = buildServer({
    checks: {},
    githubWebhooks: {
      db,
      secret,
      enqueue: async (jobs) => {
        // Redis down at intake (OQ-119): the events stay stored, never queued.
        if (options.enqueueFails?.()) throw new Error("connect ECONNREFUSED 127.0.0.1:6379");
        events.push(...jobs.filter((j) => j.organization_id === org));
      },
      enqueueSync: async (jobs) => {
        syncJobs.push(...jobs.filter((j) => j.data.organization_id === org));
      },
    },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/webhooks/github`;

  await owner`insert into organizations (id, name, slug) values (${org}, ${label}, ${`${label}-${org}`})`;
  await owner`insert into projects (id, organization_id, name) values (${project}, ${org}, ${label})`;
  for (const [id, name, ghId] of [
    [repoA, "repo-a", 810001],
    [repoB, "repo-b", 810002],
  ] as const) {
    const fullName = `${ghOwner}/${name}`;
    await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch, integration_status)
      values (${id}, ${org}, ${project}, 'github', ${fullName}, ${`https://github.com/${fullName}`}, 'main', 'active')`;
    await owner`insert into repository_integrations (organization_id, project_id, repository_id, adapter_type, adapter_version, configuration, sync_mode, status)
      values (${org}, ${project}, ${id}, 'github', '1.0.0',
        ${owner.json({ github: { installation_id: 1, repository_id: ghId, account: ghOwner } })}, 'hybrid', 'active')`;
  }

  const manifest = loadManifest();
  return {
    owner,
    org,
    project,
    repoA,
    repoB,
    events,
    syncJobs,
    async send(fixture, options = {}) {
      const raw = readFileSync(join(FIXTURES_DIR, `${fixture}.json`), "utf8").replaceAll(
        "pip-sample/",
        `${ghOwner}/`,
      );
      const body = JSON.parse(raw) as Record<string, unknown>;
      options.edit?.(body);
      const text = JSON.stringify(body);
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-github-event": manifest[fixture]?.event ?? fixture,
          "x-github-delivery": options.delivery ?? randomUUID(),
          "x-hub-signature-256": sign(text, secret),
        },
        body: text,
      });
      if (res.status !== 202) throw new Error(`${fixture}: ${res.status} ${await res.text()}`);
      return (await res.json()) as Record<string, unknown>;
    },
    async drain(ports) {
      const out: { event: ProjectEvent; result: string; reason: string | null }[] = [];
      for (; processed < events.length; processed++) {
        const job = events[processed];
        if (!job) continue;
        out.push(
          await withTenant(db, { orgId: org, userId: null }, async (tx) => {
            const event = await getProjectEvent(tx, job.event_id);
            if (!event) throw new Error(`event ${job.event_id} not stored`);
            const outcome = await processEvent(tx, event, ports);
            return { event, result: outcome.result, reason: outcome.reason };
          }),
        );
      }
      return out;
    },
    async close() {
      await app.close();
      for (const table of TABLES) await owner`delete from ${owner(table)} where organization_id = ${org}`;
      await owner`delete from organizations where id = ${org}`;
      await appSql.end({ timeout: 5 });
      await owner.end({ timeout: 5 });
    },
  };
}
