// Retention job (T-056, NFR-14; OQ-023, OQ-135) against real PostgreSQL (make test-integration). One organization
// holds old and recent raw payloads (one old payload still pointed at by an unreplayed dead letter), old and recent
// audit entries, and twelve old sync runs of one integration; a second organization checks that each pass stays in
// its own tenant. Other test organizations may exist: assertions read this file's organizations only.
import { randomUUID } from "node:crypto";
import { createDatabase, maintenanceOrganizationIds } from "@pip/db";
import { RETENTION_DEFAULTS, type RetentionConfig, runRetention } from "@pip/worker/jobs/retention";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const app = createDatabase(postgres(TEST_APP_URL, { max: 2 }));

const now = new Date("2026-12-23T03:30:00Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);

interface World {
  org: string;
  project: string;
  repository: string;
  integration: string;
}
const worlds: World[] = [];

async function world(name: string): Promise<World> {
  const w = { org: randomUUID(), project: randomUUID(), repository: randomUUID(), integration: randomUUID() };
  await owner`insert into organizations (id, name, slug) values (${w.org}, ${name}, ${`${name}-${w.org}`})`;
  await owner`insert into projects (id, organization_id, name) values (${w.project}, ${w.org}, ${name})`;
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
    values (${w.repository}, ${w.org}, ${w.project}, 'github', ${`example/${name}`}, 'https://github.com/x', 'main')`;
  await owner`insert into repository_integrations (id, organization_id, project_id, repository_id, adapter_type, adapter_version)
    values (${w.integration}, ${w.org}, ${w.project}, ${w.repository}, 'markdown', '1.0.0')`;
  worlds.push(w);
  return w;
}

async function event(w: World, ageDays: number): Promise<string> {
  const [row] = await owner`insert into project_events
      (organization_id, project_id, repository_id, integration_id, event_type, schema_version, source_type,
       source_name, entity_type, entity_external_id, external_event_id, occurred_at, payload, payload_sha256,
       created_at)
    values (${w.org}, ${w.project}, ${w.repository}, ${w.integration}, 'task.updated', 1, 'repository_adapter',
      'markdown', 'task', 'TASK-1', ${randomUUID()}, ${daysAgo(ageDays)}, ${owner.json({ title: "t" })},
      ${"0".repeat(64)}, ${daysAgo(ageDays)})
    returning id`;
  return row?.id as string;
}

async function audit(w: World, ageDays: number): Promise<string> {
  const [row] =
    await owner`insert into audit_log (organization_id, actor_type, action, target_type, target_id, created_at)
    values (${w.org}, 'system', 'seeded', 'test', ${randomUUID()}, ${daysAgo(ageDays)}) returning id`;
  return row?.id as string;
}

async function syncRun(w: World, ageDays: number): Promise<string> {
  const at = daysAgo(ageDays);
  const [row] = await owner`insert into sync_runs
      (organization_id, project_id, repository_id, integration_id, kind, result, adapter_version, started_at, finished_at)
    values (${w.org}, ${w.project}, ${w.repository}, ${w.integration}, 'full', 'succeeded', '1.0.0', ${at}, ${at})
    returning id`;
  return row?.id as string;
}

const ids = {
  oldEvent: "",
  recentEvent: "",
  deadLetteredEvent: "",
  otherOrgOldEvent: "",
  oldAudit: "",
  recentAudit: "",
  runs: [] as string[],
};
let a: World;
let b: World;

beforeAll(async () => {
  a = await world("retention-a");
  b = await world("retention-b");
  ids.oldEvent = await event(a, 200);
  ids.recentEvent = await event(a, 10);
  ids.deadLetteredEvent = await event(a, 300);
  await owner`insert into dead_letter_events (organization_id, project_id, event_id, queue, job_name, job_data, error, attempts)
    values (${a.org}, ${a.project}, ${ids.deadLetteredEvent}, 'events', 'event', '{}'::jsonb, 'boom', 5)`;
  ids.otherOrgOldEvent = await event(b, 200);
  ids.oldAudit = await audit(a, 800);
  ids.recentAudit = await audit(a, 400);
  // Twelve runs, 200 to 211 days old: all past the period, the latest ten kept for integration health.
  for (let i = 0; i < 12; i++) ids.runs.push(await syncRun(a, 200 + i));
});

afterAll(async () => {
  for (const w of worlds) {
    for (const table of [
      "sync_runs",
      "dead_letter_events",
      "audit_log",
      "project_events",
      "repository_integrations",
      "repositories",
      "projects",
    ]) {
      await owner`delete from ${owner(table)} where organization_id = ${w.org}`;
    }
    await owner`delete from organizations where id = ${w.org}`;
  }
  await owner.end({ timeout: 5 });
  await app.sql.end({ timeout: 5 });
});

/** Runs a pass and answers the counts logged for organization `a`. */
async function pass(config: Partial<RetentionConfig> = {}) {
  const logs: Record<string, unknown>[] = [];
  const report = await runRetention(
    app.db,
    { ...RETENTION_DEFAULTS, ...config },
    { now, log: (e) => logs.push(e), organizationIds: [a.org, b.org] },
  );
  const forA = logs.find((e) => e.msg === "retention applied" && e.organization_id === a.org);
  return { report, forA, logs };
}

const payloadOf = async (id: string) =>
  (await owner`select payload from project_events where id = ${id}`)[0]?.payload ?? null;

describe("retention job", () => {
  it("lists every organization, ids only, to the app role", async () => {
    const all = await maintenanceOrganizationIds(app.db);
    expect(all).toEqual(expect.arrayContaining([a.org, b.org]));
  });

  it("dry run counts what it would drop and changes nothing", async () => {
    const { report, forA, logs } = await pass({ dryRun: true });
    expect(report.dry_run).toBe(true);
    expect(forA).toMatchObject({
      dry_run: true,
      payloads_dropped: 1,
      audit_entries_pruned: 1,
      sync_runs_pruned: 2,
    });
    expect(logs.at(-1)).toMatchObject({ msg: "retention done", dry_run: true, failed: 0 });
    expect(await payloadOf(ids.oldEvent)).not.toBeNull();
    const [audits] = await owner`select count(*)::int as n from audit_log where organization_id = ${a.org}`;
    expect(audits?.n).toBe(2);
    const [runs] = await owner`select count(*)::int as n from sync_runs where organization_id = ${a.org}`;
    expect(runs?.n).toBe(12);
  });

  it("drops old payloads, keeping the event, recent payloads and those a dead letter still needs", async () => {
    const { forA } = await pass();
    expect(forA).toMatchObject({
      dry_run: false,
      payloads_dropped: 1,
      audit_entries_pruned: 1,
      sync_runs_pruned: 2,
    });
    const [old] = await owner`select payload, payload_sha256 from project_events where id = ${ids.oldEvent}`;
    expect(old).toMatchObject({ payload: null, payload_sha256: "0".repeat(64) });
    expect(await payloadOf(ids.recentEvent)).toEqual({ title: "t" });
    expect(await payloadOf(ids.deadLetteredEvent)).toEqual({ title: "t" });
    // The other organization had its own pass.
    expect(await payloadOf(ids.otherOrgOldEvent)).toBeNull();
  });

  it("prunes audit entries past the period only", async () => {
    const rows = await owner`select id from audit_log where organization_id = ${a.org}`;
    expect(rows.map((r) => r.id)).toEqual([ids.recentAudit]);
  });

  it("prunes old sync runs but keeps each integration's latest ten", async () => {
    const rows =
      await owner`select id from sync_runs where organization_id = ${a.org} order by finished_at desc`;
    expect(rows.map((r) => r.id)).toEqual(ids.runs.slice(0, 10));
  });

  it("is idempotent: a second pass finds nothing for the organization", async () => {
    const { forA } = await pass();
    expect(forA).toBeUndefined();
  });

  it("drops a dead-lettered event's payload once the dead letter is replayed", async () => {
    await owner`update dead_letter_events set replayed_at = now() where event_id = ${ids.deadLetteredEvent}`;
    const { forA } = await pass();
    expect(forA).toMatchObject({ payloads_dropped: 1 });
    expect(await payloadOf(ids.deadLetteredEvent)).toBeNull();
  });
});

describe("audit pruning stays narrow for the app role", () => {
  it("refuses a cut-off less than one year back, and outside a tenant context", async () => {
    await expect(
      app.sql.begin(async (sql) => {
        await sql`select set_config('app.org_id', ${a.org}, true)`;
        await sql`select app.prune_audit_log(now() - interval '30 days')`;
      }),
    ).rejects.toThrow(/one-year floor/);
    await expect(app.sql`select app.prune_audit_log(now() - interval '400 days')`).rejects.toThrow(
      /tenant context/,
    );
  });

  it("still cannot delete audit entries directly", async () => {
    await expect(
      app.sql.begin(async (sql) => {
        await sql`select set_config('app.org_id', ${a.org}, true)`;
        await sql`delete from audit_log where organization_id = ${a.org}`;
      }),
    ).rejects.toThrow(/permission denied/);
  });
});
