// Project events, sync results, dead letters and audit log (T-024, FR-2.6, FR-9.7, FR-9.9, FR-10.5) against real
// PostgreSQL (make test-integration). Tenants are seeded as the owner; rows are written as the app role.
import { createHash, randomUUID } from "node:crypto";
import {
  auditLog,
  createDatabase,
  deadLetterEvents,
  type NewProjectEvent,
  type ProjectEvent,
  projectEvents,
  recordEvents,
  SYNC_RESULTS,
  syncResults,
  type TenantTransaction,
} from "@pip/db";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

// Children first: the order rows are deleted in.
const EVENT_TABLES = ["audit_log", "dead_letter_events", "sync_results", "project_events"] as const;

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
// Two connections, so concurrent inserts really run in parallel.
const app = createDatabase(postgres(TEST_APP_URL, { max: 2 }));

// Drizzle wraps driver errors; the PostgreSQL message is on `cause`.
const pgError = (pattern: RegExp) =>
  expect.objectContaining({ cause: expect.objectContaining({ message: expect.stringMatching(pattern) }) });

interface Tenant {
  org: string;
  user: string;
  project: string;
  /** Two repositories of `project`, each with one integration. */
  repositories: [string, string];
  integrations: [string, string];
}

async function seedTenant(label: string): Promise<Tenant> {
  const t: Tenant = {
    org: randomUUID(),
    user: randomUUID(),
    project: randomUUID(),
    repositories: [randomUUID(), randomUUID()],
    integrations: [randomUUID(), randomUUID()],
  };
  await owner`insert into users (id, email, name) values (${t.user}, ${`${t.user}@example.test`}, ${label})`;
  await owner`insert into organizations (id, name, slug) values (${t.org}, ${label}, ${`${label}-${t.org}`})`;
  await owner`insert into projects (id, organization_id, name) values (${t.project}, ${t.org}, ${label})`;
  for (const i of [0, 1] as const) {
    await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
      values (${t.repositories[i]}, ${t.org}, ${t.project}, 'github', ${t.repositories[i]}, 'https://github.com/x/y', 'main')`;
    await owner`insert into repository_integrations (id, organization_id, project_id, repository_id, adapter_type, adapter_version)
      values (${t.integrations[i]}, ${t.org}, ${t.project}, ${t.repositories[i]}, 'markdown', '1.0.0')`;
  }
  return t;
}

let a: Tenant;
let b: Tenant;

beforeAll(async () => {
  a = await seedTenant("events-a");
  b = await seedTenant("events-b");
});

afterAll(async () => {
  const tenants = [a, b].filter(Boolean);
  const orgs = tenants.map((t) => t.org);
  for (const table of [...EVENT_TABLES, "repository_integrations", "repositories", "projects"]) {
    await owner`delete from ${owner(table)} where organization_id = any(${orgs})`;
  }
  await owner`delete from organizations where id = any(${orgs})`;
  await owner`delete from users where id = any(${tenants.map((t) => t.user)})`;
  await owner.end({ timeout: 5 });
  await app.sql.end({ timeout: 5 });
});

const as = <T>(t: Tenant, fn: (tx: TenantTransaction) => Promise<T>) =>
  app.withTenant({ orgId: t.org, userId: t.user }, fn);

const PAYLOAD = { title: "Ship it", status: "done" };
const event = (t: Tenant, extra: Partial<NewProjectEvent> = {}): NewProjectEvent => ({
  organizationId: t.org,
  projectId: t.project,
  repositoryId: t.repositories[0],
  integrationId: t.integrations[0],
  eventType: "task.updated",
  schemaVersion: 1,
  sourceType: "repository_adapter",
  sourceName: "markdown-adapter",
  adapterVersion: "1.2.0",
  entityType: "task",
  entityExternalId: "TASK-1",
  externalEventId: randomUUID(),
  occurredAt: new Date("2026-11-30T10:00:00Z"),
  sequence: 7,
  payload: PAYLOAD,
  rawText: JSON.stringify(PAYLOAD),
  ...extra,
});
const platformEvent = (t: Tenant, extra: Partial<NewProjectEvent> = {}): NewProjectEvent => ({
  ...event(t, { repositoryId: null, integrationId: null, sourceType: "platform", sourceName: "platform" }),
  externalEventId: undefined,
  ...extra,
});
const record = (t: Tenant, ...events: NewProjectEvent[]) => as(t, (tx) => recordEvents(tx, events));
async function recordOne(t: Tenant, values: NewProjectEvent = event(t)): Promise<ProjectEvent> {
  const { stored } = await record(t, values);
  if (!stored[0]) throw new Error("event not stored");
  return stored[0];
}
const countByExternalId = async (id: string) => {
  const [row] = await owner`select count(*)::int as n from project_events where external_event_id = ${id}`;
  return row?.n;
};

describe("deduplication on (integration_id, source_name, external_event_id) (FR-9.6)", () => {
  it("a resent event is reported as a duplicate and changes nothing", async () => {
    const first = event(a);
    const stored = await recordOne(a, first);
    const again = await record(a, { ...first, payload: { title: "Changed" }, rawText: "changed" });
    expect(again).toEqual({ stored: [], duplicates: [first.externalEventId] });
    const rows = await as(a, (tx) =>
      tx.select().from(projectEvents).where(eq(projectEvents.externalEventId, stored.externalEventId)),
    );
    expect(rows).toEqual([stored]);
  });

  it("a batch reports new events, known events and repeats within it, in order", async () => {
    const known = event(a);
    await record(a, known);
    const [one, two] = [event(a), event(a)];
    const result = await record(a, one, known, two, one);
    expect(result.stored.map((e) => e.externalEventId)).toEqual([one.externalEventId, two.externalEventId]);
    expect(result.duplicates).toEqual([known.externalEventId, one.externalEventId]);
  });

  it("the same id from another integration or another source is a different event", async () => {
    const first = event(a);
    await record(a, first);
    const other = { repositoryId: a.repositories[1], integrationId: a.integrations[1] };
    const result = await record(a, { ...first, ...other }, { ...first, sourceName: "claude-code" });
    expect(result.stored).toHaveLength(2);
    expect(result.duplicates).toEqual([]);
  });

  it("concurrent overlapping batches in opposite order store each event once", async () => {
    const events = Array.from({ length: 20 }, () => event(a));
    const results = await Promise.all([record(a, ...events), record(a, ...[...events].reverse())]);
    expect(results.flatMap((r) => r.stored)).toHaveLength(20);
    expect(results.flatMap((r) => r.duplicates)).toHaveLength(20);
    for (const e of events) expect(await countByExternalId(e.externalEventId ?? "")).toBe(1);
  });

  it("the unique key holds without the helper", async () => {
    const stored = await recordOne(a);
    const copy = { ...stored, id: randomUUID() };
    await expect(as(a, (tx) => tx.insert(projectEvents).values(copy))).rejects.toEqual(
      pgError(/project_events_source_event_key/),
    );
    const inserted = await as(a, (tx) =>
      tx.insert(projectEvents).values(copy).onConflictDoNothing().returning(),
    );
    expect(inserted).toEqual([]);
  });

  it("an empty batch is fine", async () => {
    expect(await record(a)).toEqual({ stored: [], duplicates: [] });
  });
});

describe("events without an integration (OQ-044)", () => {
  it("get a generated external event id and never collide", async () => {
    const { stored, duplicates } = await record(a, platformEvent(a), platformEvent(a));
    expect(duplicates).toEqual([]);
    expect(new Set(stored.map((e) => e.externalEventId)).size).toBe(2);
  });

  it("only manual, platform and agent (MCP, OQ-146) sources may omit the integration", async () => {
    await recordOne(a, platformEvent(a, { sourceType: "manual", sourceName: "web" }));
    await recordOne(a, platformEvent(a, { sourceType: "agent", sourceName: "mcp" }));
    await expect(record(a, platformEvent(a, { sourceType: "repository_adapter" }))).rejects.toEqual(
      pgError(/project_events_integration_check/),
    );
  });

  it("an integration event needs its external event id", async () => {
    await expect(record(a, event(a, { externalEventId: undefined }))).rejects.toThrow(TypeError);
  });
});

describe("payload stored as received (FR-2.6, FR-9.7)", () => {
  it("keeps every envelope field, the payload and the hash of the raw text", async () => {
    const payload = { z: 1, a: { nested: [null, true, 1.5, "é✓"] }, empty: {} };
    const rawText = '{ "z": 1,\n  "a": {"nested": [null, true, 1.5, "é✓"]}, "empty": {} }';
    const input = event(a, { payload, rawText });
    const stored = await recordOne(a, input);
    const { rawText: _, ...fields } = input;
    expect(stored).toMatchObject(fields);
    expect(stored.payload).toEqual(payload);
    expect(stored.payloadSha256).toBe(createHash("sha256").update(rawText, "utf8").digest("hex"));
    expect(stored.enqueuedAt).toBeNull();
    const [row] = await owner`select jsonb_typeof(payload) as type, payload ->> 'z' as z
      from project_events where id = ${stored.id}`;
    expect(row).toEqual({ type: "object", z: "1" });
  });

  it("hashes raw bytes the same as their text", async () => {
    const rawText = JSON.stringify(PAYLOAD);
    const fromText = await recordOne(a, event(a, { rawText }));
    const fromBytes = await recordOne(a, event(a, { rawText: Buffer.from(rawText) }));
    expect(fromBytes.payloadSha256).toBe(fromText.payloadSha256);
  });

  it("the payload can be dropped while the metadata stays (OQ-023)", async () => {
    const stored = await recordOne(a);
    await as(a, (tx) =>
      tx.update(projectEvents).set({ payload: null }).where(eq(projectEvents.id, stored.id)),
    );
    const [row] = await as(a, (tx) => tx.select().from(projectEvents).where(eq(projectEvents.id, stored.id)));
    expect(row).toEqual({ ...stored, payload: null });
  });

  it.each([
    ["source type", { sourceType: "fax" }, /project_events_(source_type|integration)_check/],
    ["schema version", { schemaVersion: 0 }, /project_events_schema_version_check/],
    ["empty event id", { externalEventId: "" }, /project_events_external_event_id_check/],
    ["long event id", { externalEventId: "x".repeat(201) }, /project_events_external_event_id_check/],
    ["non-object payload", { payload: [1] as never }, /project_events_payload_check/],
  ])("rejects a bad %s", async (_label, extra, error) => {
    await expect(record(a, event(a, extra))).rejects.toEqual(pgError(error));
  });
});

describe("sync results (FR-9.9)", () => {
  const result = (e: ProjectEvent, extra: Partial<typeof syncResults.$inferInsert> = {}) => ({
    organizationId: e.organizationId,
    projectId: e.projectId,
    eventId: e.id,
    result: "applied",
    ...extra,
  });
  const insert = (values: typeof syncResults.$inferInsert) =>
    as(a, (tx) => tx.insert(syncResults).values(values).returning());

  it.each(SYNC_RESULTS)("records %s with a reason", async (value) => {
    const [row] = await insert(result(await recordOne(a), { result: value, reason: "because" }));
    expect(row).toMatchObject({ result: value, reason: "because" });
  });

  it("only an applied result may omit the reason, and other values are refused", async () => {
    await insert(result(await recordOne(a)));
    const e = await recordOne(a);
    for (const value of SYNC_RESULTS.filter((r) => r !== "applied")) {
      await expect(insert(result(e, { result: value }))).rejects.toEqual(
        pgError(/sync_results_reason_check/),
      );
    }
    await expect(insert(result(e, { result: "maybe", reason: "x" }))).rejects.toEqual(
      pgError(/sync_results_result_check/),
    );
  });

  it("one row per event; a replay updates it", async () => {
    const e = await recordOne(a);
    await insert(result(e, { result: "failed", reason: "timeout" }));
    await expect(insert(result(e))).rejects.toEqual(pgError(/sync_results_event_key/));
    const [row] = await as(a, (tx) =>
      tx
        .insert(syncResults)
        .values(result(e))
        .onConflictDoUpdate({ target: syncResults.eventId, set: { result: "applied", reason: null } })
        .returning(),
    );
    expect(row).toMatchObject({ eventId: e.id, result: "applied", reason: null });
  });
});

describe("dead letters (FR-9.12)", () => {
  const letter = (t: Tenant, extra: Partial<typeof deadLetterEvents.$inferInsert> = {}) => ({
    organizationId: t.org,
    queue: "sync",
    jobName: "full-sync",
    jobData: { integrationId: t.integrations[0] },
    error: "GitHub unreachable",
    attempts: 5,
    ...extra,
  });
  const insert = (t: Tenant, values: typeof deadLetterEvents.$inferInsert) =>
    as(t, (tx) => tx.insert(deadLetterEvents).values(values).returning());

  it("holds a failed event and a job that is no event, and can be marked replayed", async () => {
    const e = await recordOne(a);
    await insert(a, letter(a, { queue: "events", projectId: a.project, eventId: e.id }));
    const [row] = await insert(a, letter(a));
    expect(row).toMatchObject({ eventId: null, projectId: null, attempts: 5, replayedAt: null });
    const replayedAt = new Date();
    const [updated] = await as(a, (tx) =>
      tx
        .update(deadLetterEvents)
        .set({ replayedAt })
        .where(eq(deadLetterEvents.id, row?.id ?? ""))
        .returning(),
    );
    expect(updated?.replayedAt).toEqual(replayedAt);
  });

  it("an event needs its own project", async () => {
    const e = await recordOne(b);
    await expect(insert(a, letter(a, { eventId: e.id }))).rejects.toEqual(
      pgError(/dead_letter_events_event_project_check/),
    );
    await expect(insert(a, letter(a, { projectId: a.project, eventId: e.id }))).rejects.toEqual(
      pgError(/dead_letter_events_event_fk/),
    );
  });
});

describe("audit log (FR-10.5)", () => {
  const entry = (t: Tenant, extra: Partial<typeof auditLog.$inferInsert> = {}) => ({
    organizationId: t.org,
    actorType: "user",
    action: "member.role_changed",
    targetType: "organization_member",
    targetId: randomUUID(),
    before: { role: "member" },
    after: { role: "admin" },
    ...extra,
  });
  const insert = (t: Tenant, values: typeof auditLog.$inferInsert) =>
    as(t, (tx) => tx.insert(auditLog).values(values).returning());

  it("records who, what, when, before and after; the actor defaults to the acting user", async () => {
    const values = entry(a);
    const [row] = await insert(a, values);
    expect(row).toMatchObject({ ...values, actorId: a.user, projectId: null });
    expect(row?.createdAt).toBeInstanceOf(Date);
  });

  it("a system action needs no actor id; a user or agent action does", async () => {
    const asSystem = (actorType: string) =>
      app.withTenant({ orgId: a.org }, (tx) =>
        tx.insert(auditLog).values(entry(a, { actorType })).returning(),
      );
    expect((await asSystem("system"))[0]?.actorId).toBeNull();
    for (const type of ["user", "agent"]) {
      await expect(asSystem(type)).rejects.toEqual(pgError(/audit_log_actor_check/));
    }
    await expect(insert(a, entry(a, { actorType: "ghost" }))).rejects.toEqual(
      pgError(/audit_log_actor_type_check/),
    );
  });

  it("the app role can neither change, delete nor truncate entries", async () => {
    const [row] = await insert(a, entry(a));
    const id = row?.id ?? "";
    const denied = pgError(/permission denied for table audit_log/);
    const attempts: ((tx: TenantTransaction) => Promise<unknown>)[] = [
      (tx) => tx.update(auditLog).set({ action: "nothing" }).where(eq(auditLog.id, id)),
      (tx) => tx.delete(auditLog).where(eq(auditLog.id, id)),
      (tx) => tx.execute(sql`truncate audit_log`),
      (tx) =>
        tx
          .insert(auditLog)
          .values(entry(a, { id }))
          .onConflictDoUpdate({ target: auditLog.id, set: { action: "nothing" } }),
    ];
    for (const attempt of attempts) await expect(as(a, attempt)).rejects.toEqual(denied);
    const rows = await as(a, (tx) => tx.select().from(auditLog).where(eq(auditLog.id, id)));
    expect(rows).toEqual([row]);
  });

  it("holds exactly INSERT and SELECT for the app role", async () => {
    const grants = await owner`select privilege_type as p from information_schema.role_table_grants
      where table_schema = 'public' and table_name = 'audit_log' and grantee = 'pip_app' order by 1`;
    expect(grants.map((g) => g.p)).toEqual(["INSERT", "SELECT"]);
    const columns = await owner`select distinct privilege_type as p from information_schema.role_column_grants
      where table_schema = 'public' and table_name = 'audit_log' and grantee = 'pip_app' order by 1`;
    expect(columns.map((g) => g.p)).toEqual(["INSERT", "SELECT"]);
  });
});

describe("tenant isolation", () => {
  it.each(EVENT_TABLES)("%s has row level security and the tenant_isolation policy", async (table) => {
    const [row] = await owner`
      select c.relrowsecurity as rls,
        exists (select 1 from pg_policies p where p.tablename = c.relname and p.policyname = 'tenant_isolation') as policy
      from pg_class c where c.relname = ${table} and c.relnamespace = 'public'::regnamespace`;
    expect(row).toEqual({ rls: true, policy: true });
  });

  it("a cross-org select returns nothing, and neither does one outside withTenant", async () => {
    for (const t of [a, b]) {
      const e = await recordOne(t);
      const scope = { organizationId: t.org, projectId: t.project };
      await as(t, async (tx) => {
        await tx.insert(syncResults).values({ ...scope, eventId: e.id, result: "applied" });
        await tx.insert(deadLetterEvents).values({
          ...scope,
          eventId: e.id,
          queue: "events",
          jobName: "process",
          jobData: {},
          error: "x",
          attempts: 1,
        });
        await tx
          .insert(auditLog)
          .values({ ...scope, actorType: "user", action: "x", targetType: "project", targetId: t.project });
      });
    }
    for (const table of EVENT_TABLES) {
      const query = sql`select distinct organization_id as org from ${sql.identifier(table)}`;
      for (const t of [a, b]) {
        expect([...(await as(t, (tx) => tx.execute(query)))]).toEqual([{ org: t.org }]);
      }
      expect(await app.db.execute(query)).toHaveLength(0);
    }
  });

  it("rejects rows written into another organization", async () => {
    const denied = pgError(/row-level security/);
    await expect(record(a, event(b))).rejects.toEqual(denied);
    await expect(
      as(a, (tx) =>
        tx.insert(auditLog).values({
          organizationId: b.org,
          actorType: "user",
          action: "x",
          targetType: "project",
          targetId: b.project,
        }),
      ),
    ).rejects.toEqual(denied);
  });

  it("an event stays in its organization: project, repository and integration", async () => {
    const cases: [Partial<NewProjectEvent>, RegExp][] = [
      [
        { projectId: b.project, repositoryId: null, integrationId: null, sourceType: "manual" },
        /events_project_fk/,
      ],
      [{ repositoryId: b.repositories[0] }, /project_events_repository_fk/],
      [{ integrationId: b.integrations[0] }, /project_events_integration_fk/],
    ];
    for (const [extra, error] of cases) {
      await expect(record(a, event(a, extra))).rejects.toEqual(pgError(error));
    }
  });

  it("another organization's event id does not count as a duplicate", async () => {
    const mine = await recordOne(a);
    const result = await record(b, event(b, { externalEventId: mine.externalEventId }));
    expect(result.stored).toHaveLength(1);
  });

  it("a sync result cannot point at another organization's event", async () => {
    const e = await recordOne(b);
    await expect(
      as(a, (tx) =>
        tx
          .insert(syncResults)
          .values({ organizationId: a.org, projectId: a.project, eventId: e.id, result: "applied" }),
      ),
    ).rejects.toEqual(pgError(/sync_results_event_fk/));
  });
});
