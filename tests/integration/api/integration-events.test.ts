// Event intake POST /api/integrations/events (T-037, FR-9.3–FR-9.7, FR-3.6, NFR-7, OQ-116–OQ-119) against real
// PostgreSQL: every response of event-envelope-contract.md, deduplication, raw payload kept, token scope, and
// events stored but left unqueued when the queue is down. The queue is a fake: jobs are recorded, not sent.
import { createHash, randomUUID } from "node:crypto";
import { buildServer, createEventsQueue, type EventJob } from "@pip/api/server";
import { JOB_RETRY } from "@pip/contracts";
import {
  createDatabase,
  createIntegrationToken,
  createSql,
  revokeIntegrationToken,
  withTenant,
} from "@pip/db";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = createSql(TEST_OWNER_URL);
const appSql = createSql(TEST_APP_URL);
const { db } = createDatabase(appSql);

interface Integration {
  org: string;
  user: string;
  project: string;
  repository: string;
  integration: string;
  token: string;
  tokenId: string;
}

const orgs: string[] = [];
const users: string[] = [];

async function seedOrg(label: string): Promise<{ org: string; user: string }> {
  const org = randomUUID();
  const user = randomUUID();
  orgs.push(org);
  users.push(user);
  await owner`insert into users (id, email, name) values (${user}, ${`${user}@example.test`}, ${label})`;
  await owner`insert into organizations (id, name, slug) values (${org}, ${label}, ${`${label}-${org}`})`;
  await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${org}, ${user}, 'owner', 'active')`;
  return { org, user };
}

/** A project with one repository, its integration and a live integration token. */
async function seedIntegration(
  { org, user }: { org: string; user: string },
  status = "active",
): Promise<Integration> {
  const project = randomUUID();
  const repository = randomUUID();
  const integration = randomUUID();
  await owner`insert into projects (id, organization_id, name) values (${project}, ${org}, ${`p-${project}`})`;
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
    values (${repository}, ${org}, ${project}, 'github', ${`acme/${repository}`}, 'https://github.com/acme/x', 'main')`;
  await owner`insert into repository_integrations
      (id, organization_id, project_id, repository_id, adapter_type, adapter_version, status)
    values (${integration}, ${org}, ${project}, ${repository}, 'markdown', '1.0.0', ${status})`;
  const { token, record } = await withTenant(db, { orgId: org, userId: user }, (tx) =>
    createIntegrationToken(tx, { organizationId: org, projectId: project, integrationId: integration }),
  );
  return { org, user, project, repository, integration, token: token.reveal(), tokenId: record.id };
}

let a: Integration;
/** A second project of `a`'s organization. */
let a2: Integration;
let paused: Integration;
let b: Integration;

let jobs: EventJob[];
let queueDown: boolean;
let app: FastifyInstance;

beforeAll(async () => {
  const orgA = await seedOrg("intake-a");
  a = await seedIntegration(orgA);
  a2 = await seedIntegration(orgA);
  paused = await seedIntegration(orgA, "paused");
  b = await seedIntegration(await seedOrg("intake-b"));
  app = buildServer({
    checks: {},
    intake: {
      db,
      enqueue: async (added) => {
        if (queueDown) throw new Error("Connection is closed.");
        jobs.push(...added);
      },
    },
  });
});

beforeEach(() => {
  jobs = [];
  queueDown = false;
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
    await owner`delete from ${owner(table)} where organization_id = any(${orgs})`;
  }
  await owner`delete from organizations where id = any(${orgs})`;
  await owner`delete from users where id = any(${users})`;
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

const NOW = "2026-12-20T10:00:00+00:00";
/** An agent's event names no repository, so only its organization and project are checked. */
const UNSCOPED = { repository_id: null, source: { type: "agent", name: "claude-code" } };

function envelope(to: Integration, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const id = randomUUID();
  return {
    event_id: `evt-${id}`,
    event_type: "task.created",
    schema_version: 1,
    organization_id: to.org,
    project_id: to.project,
    repository_id: to.repository,
    source: { type: "repository_adapter", name: "markdown-adapter", adapter_version: "1.2.0" },
    entity: { type: "task", external_id: `T-${id}` },
    occurred_at: NOW,
    sequence: 1,
    payload: {
      external_id: `T-${id}`,
      title: "Write the intake",
      status: "in_progress",
      source: { type: "markdown", path: "BACKLOG.md", reference: "#t" },
      updated_at: NOW,
      // Unknown payload keys are kept as received (OQ-044).
      x_custom: { kept: [1, "two"] },
    },
    ...overrides,
  };
}

function post(token: string | null, body: unknown, server = app) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  return server.inject({
    method: "POST",
    url: "/api/integrations/events",
    headers: {
      "content-type": "application/json",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    payload,
  });
}

async function storedEvents(externalEventIds: string[]) {
  return owner`select * from project_events where external_event_id = any(${externalEventIds})`;
}

describe("202 accepted", () => {
  it("stores one envelope with its payload unchanged, queues it and marks it enqueued", async () => {
    const event = envelope(a);
    const raw = JSON.stringify(event);
    const res = await post(a.token, raw);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ accepted: [event.event_id], duplicates: [] });

    const [row] = await storedEvents([event.event_id as string]);
    expect(row).toMatchObject({
      organization_id: a.org,
      project_id: a.project,
      repository_id: a.repository,
      integration_id: a.integration,
      event_type: "task.created",
      source_type: "repository_adapter",
      source_name: "markdown-adapter",
      adapter_version: "1.2.0",
      entity_type: "task",
      payload: event.payload,
      payload_sha256: createHash("sha256").update(raw).digest("hex"),
    });
    expect(row?.enqueued_at).toBeInstanceOf(Date);
    expect(jobs).toEqual([{ organization_id: a.org, project_id: a.project, event_id: row?.id }]);
  });

  it("accepts a batch; its events share the hash of the request body", async () => {
    const events = [
      envelope(a),
      envelope(a, { repository_id: null, source: { type: "agent", name: "claude" } }),
    ];
    const res = await post(a.token, { events });
    expect(res.statusCode).toBe(202);
    expect(res.json().accepted).toEqual(events.map((e) => e.event_id));
    const rows = await storedEvents(events.map((e) => e.event_id as string));
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.payload_sha256)).size).toBe(1);
    expect(rows.find((r) => r.source_name === "claude")?.repository_id).toBeNull();
    expect(jobs).toHaveLength(2);
  });
});

describe("deduplication (FR-9.6)", () => {
  it("stores an event sent twice once and reports the second as a duplicate", async () => {
    const event = envelope(a);
    expect((await post(a.token, event)).json()).toEqual({ accepted: [event.event_id], duplicates: [] });
    const again = await post(a.token, event);
    expect(again.statusCode).toBe(202);
    expect(again.json()).toEqual({ accepted: [], duplicates: [event.event_id] });
    expect(await storedEvents([event.event_id as string])).toHaveLength(1);
    expect(jobs).toHaveLength(1);
  });

  it("reports a repeat within one batch as a duplicate", async () => {
    const event = envelope(a);
    const res = await post(a.token, { events: [event, event] });
    expect(res.json()).toEqual({ accepted: [event.event_id], duplicates: [event.event_id] });
    expect(await storedEvents([event.event_id as string])).toHaveLength(1);
    expect(jobs).toHaveLength(1);
  });

  it("keeps the same event id of another source apart", async () => {
    const first = envelope(a);
    const second = { ...first, source: { type: "cli", name: "pip-sync" } };
    await post(a.token, first);
    expect((await post(a.token, second)).json()).toEqual({ accepted: [first.event_id], duplicates: [] });
  });
});

describe("queue down (OQ-119)", () => {
  it("still answers 202 with the event stored unqueued, and queues it when the sender retries", async () => {
    const event = envelope(a);
    queueDown = true;
    const res = await post(a.token, event);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ accepted: [event.event_id], duplicates: [] });
    const [row] = await storedEvents([event.event_id as string]);
    expect(row?.enqueued_at).toBeNull();

    queueDown = false;
    const retry = await post(a.token, event);
    expect(retry.json()).toEqual({ accepted: [], duplicates: [event.event_id] });
    expect(jobs).toEqual([{ organization_id: a.org, project_id: a.project, event_id: row?.id }]);
    const [after] = await storedEvents([event.event_id as string]);
    expect(after?.enqueued_at).toBeInstanceOf(Date);
  });
});

describe("400 validation", () => {
  it("refuses a body that is not JSON", async () => {
    const res = await post(a.token, "{not json");
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "validation" });
  });

  it("refuses another content type", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/integrations/events",
      headers: { "content-type": "text/plain", authorization: `Bearer ${a.token}` },
      payload: JSON.stringify(envelope(a)),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "validation" });
  });

  it("names the envelope and payload fields that fail", async () => {
    const event = envelope(a, { occurred_at: "yesterday" });
    (event.payload as Record<string, unknown>).title = 42;
    const res = await post(a.token, event);
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.error).toBe("validation");
    expect(body.issues.map((i: { field: string }) => i.field)).toContain("occurred_at");

    const payloadOnly = envelope(a);
    (payloadOnly.payload as Record<string, unknown>).title = 42;
    const res2 = await post(a.token, payloadOnly);
    expect(res2.json().issues.map((i: { field: string }) => i.field)).toEqual(["payload.title"]);
  });

  it("stores nothing of a batch with one invalid event", async () => {
    const good = envelope(a);
    const bad = envelope(a, { schema_version: 99 });
    const res = await post(a.token, { events: [good, bad] });
    expect(res.statusCode).toBe(400);
    expect(res.json().issues[0].field).toBe("events.1.schema_version");
    expect(await storedEvents([good.event_id as string])).toHaveLength(0);
    expect(jobs).toEqual([]);
  });

  it("refuses the NUL character, which jsonb cannot store, with 400 not 500", async () => {
    const event = envelope(a);
    (event.payload as Record<string, unknown>).title = "bad\u0000title";
    const res = await post(a.token, event);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: "validation",
      issues: [{ field: "payload.title", message: expect.stringContaining("NUL") }],
    });
    expect(await storedEvents([event.event_id as string])).toHaveLength(0);
  });
});

describe("401 unauthenticated", () => {
  it.each([
    ["no token", null],
    ["an unknown token", "pip_it_unknown"],
    ["an API token's shape", "not-a-token"],
  ])("refuses %s", async (_label, token) => {
    const res = await post(token, envelope(a));
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: "unauthenticated" });
  });

  it("refuses a revoked token", async () => {
    const revoked = await seedIntegration({ org: a.org, user: a.user });
    const done = await withTenant(db, { orgId: a.org, userId: a.user }, (tx) =>
      revokeIntegrationToken(tx, revoked.tokenId),
    );
    expect(done).toBe(true);
    const res = await post(revoked.token, envelope(revoked));
    expect(res.statusCode).toBe(401);
  });

  it("checks the token before the body", async () => {
    const res = await post("pip_it_unknown", "{not json");
    expect(res.statusCode).toBe(401);
  });
});

describe("403 forbidden: a token sends only for its own scope (FR-9.5, NFR-7)", () => {
  it("cannot post into another project of its organization", async () => {
    const event = envelope(a2, UNSCOPED);
    const res = await post(a.token, event);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: "forbidden" });
    expect(await storedEvents([event.event_id as string])).toHaveLength(0);
  });

  it("cannot post into another organization", async () => {
    const res = await post(a.token, envelope(b, UNSCOPED));
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: "forbidden" });
  });

  it("cannot name another repository, even in its own project's organization (OQ-118)", async () => {
    const event = envelope(a, { repository_id: a2.repository });
    const res = await post(a.token, event);
    expect(res.statusCode).toBe(403);
    expect(await storedEvents([event.event_id as string])).toHaveLength(0);
  });

  it("refuses the whole batch when one event is out of scope", async () => {
    const good = envelope(a);
    const res = await post(a.token, { events: [good, envelope(b, UNSCOPED)] });
    expect(res.statusCode).toBe(403);
    expect(await storedEvents([good.event_id as string])).toHaveLength(0);
  });

  it("refuses a paused integration (OQ-117)", async () => {
    const res = await post(paused.token, envelope(paused));
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: "forbidden" });
  });
});

describe("503 unavailable", () => {
  it("answers 503 when PostgreSQL cannot be reached, so the sender retries", async () => {
    const downSql = createSql("postgres://pip_app:pip_test@127.0.0.1:1/pip_test");
    const down = buildServer({
      checks: {},
      intake: { db: createDatabase(downSql).db, enqueue: async () => {} },
    });
    try {
      const res = await post(a.token, envelope(a), down);
      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({ error: "unavailable" });
    } finally {
      await down.close();
      await downSql.end({ timeout: 1 });
    }
  });
});

describe("events queue", () => {
  // Database 7 of the test Redis: no worker of the worker tests consumes these jobs.
  const connection = new Redis(`${process.env.TEST_REDIS_URL ?? "redis://localhost:56379"}/7`, {
    maxRetriesPerRequest: 1,
  });
  const { queue, enqueue } = createEventsQueue(connection);

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    connection.disconnect();
  });

  it("adds one job per event with the event id as job id and the retry policy; a second add adds none", async () => {
    const job: EventJob = { organization_id: a.org, project_id: a.project, event_id: randomUUID() };
    await enqueue([job]);
    await enqueue([job]);
    const jobs = await queue.getJobs(["waiting"]);
    expect(jobs.map((j) => [j.id, j.name, j.data])).toEqual([[job.event_id, "event", job]]);
    expect(jobs[0]?.opts).toMatchObject({
      attempts: JOB_RETRY.attempts,
      backoff: { type: "exponential", delay: JOB_RETRY.backoffMs },
    });
  });
});
