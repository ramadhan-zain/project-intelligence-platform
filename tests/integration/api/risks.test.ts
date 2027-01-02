// Delivery risks (T-088, FR-6.2, OQ-014, OQ-097, OQ-098, OQ-191) against real PostgreSQL: each flag with its rule,
// item and inputs; blocked time from task history (the latest blocked stretch); the project's thresholds; the
// organization's calendar date; project readers only.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, move, ok, owner, startServer, stopServer, task, type World, world } from "./planning-world.js";

beforeAll(startServer);
afterAll(stopServer);

interface Risks {
  today: string;
  time_zone: string;
  thresholds: { blocked_days: number; approval_pending_days: number };
  rules: { kind: string; rule: string; count: number }[];
  flags: {
    kind: string;
    rule: string;
    entity: { type: string; id: string; title: string };
    inputs: Record<string, unknown>;
    related: { id: string; title: string }[];
  }[];
}

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);
const dateOffset = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

/** Moves every version of the task's current blocked stretch `days` into the past. */
async function blockedFor(taskId: string, days: number) {
  await owner`update task_versions set created_at = ${daysAgo(days)}
    where task_id = ${taskId} and status = 'blocked'`;
}

async function seed(w: World) {
  // Two days either side of today, so the organization's time zone cannot move a date across "today".
  const overdue = await task(w, { title: "Overdue", due_date: dateOffset(-2) });
  await task(w, { title: "Due later", due_date: dateOffset(2) });
  await move(w, await task(w, { title: "Done late", due_date: dateOffset(-2) }), "done");

  const stuck = await move(w, await task(w, { title: "Stuck" }), "blocked");
  await blockedFor(stuck.id, 5);
  await move(w, await task(w, { title: "Just blocked" }), "blocked");
  // Blocked long ago, freed, blocked again today: counts from today.
  const again = await move(w, await task(w, { title: "Blocked again" }), "blocked");
  await blockedFor(again.id, 9);
  await move(w, again, "in_progress", "blocked");

  const late = await ok<{ id: string }>(
    call("POST", `${w.base}/milestones`, w.mgr.cookie, { name: "Beta", target_date: dateOffset(-2) }),
    201,
  );
  const open = await task(w, { title: "Beta work", milestone_id: late.id });
  await move(w, await task(w, { title: "Beta done", milestone_id: late.id }), "done");
  const finished = await ok<{ id: string }>(
    call("POST", `${w.base}/milestones`, w.mgr.cookie, { name: "Alpha", target_date: dateOffset(-2) }),
    201,
  );
  await move(w, await task(w, { title: "Alpha done", milestone_id: finished.id }), "done");

  const [old] = await owner<{ id: string }[]>`insert into approvals
      (organization_id, project_id, entity_type, entity_id, approval_type, requested_by, created_at)
    values (${w.orgId}, ${w.projectId}, 'deliverable', ${late.id}, 'client', ${w.mgr.userId}, ${daysAgo(6)})
    returning id`;
  await owner`insert into approvals
      (organization_id, project_id, entity_type, entity_id, approval_type, requested_by, created_at)
    values (${w.orgId}, ${w.projectId}, 'deliverable', ${finished.id}, 'internal', ${w.mgr.userId}, ${daysAgo(1)})`;
  return { overdue, stuck, late, open, old: old as { id: string } };
}

describe("risks", () => {
  it("flags each rule on its items with the inputs it read", async () => {
    const w = await world();
    const t = await seed(w);
    const r = await ok<Risks>(call("GET", `${w.base}/risks`, w.viewer.cookie));

    expect(r.time_zone).toBe("UTC");
    expect(r.today).toBe(new Date().toISOString().slice(0, 10));
    expect(r.thresholds).toEqual({ blocked_days: 3, approval_pending_days: 5 });
    expect(r.rules.map((x) => [x.kind, x.count])).toEqual([
      ["task_overdue", 1],
      ["task_blocked", 1],
      ["milestone_overdue", 1],
      ["approval_pending", 1],
    ]);
    expect(r.flags.map((f) => [f.kind, f.entity.type, f.entity.title])).toEqual([
      ["task_overdue", "task", "Overdue"],
      ["task_blocked", "task", "Stuck"],
      ["milestone_overdue", "milestone", "Beta"],
      ["approval_pending", "approval", "Beta"],
    ]);

    const [overdue, blocked, milestone, approval] = r.flags;
    expect(overdue).toMatchObject({
      entity: { id: t.overdue.id },
      rule: "due date passed and the task is not done or cancelled",
      inputs: { due_date: dateOffset(-2), today: r.today, status: "backlog" },
      related: [],
    });
    expect(blocked?.entity.id).toBe(t.stuck.id);
    expect(blocked?.inputs).toMatchObject({ days_blocked: 5, blocked_days: 3 });
    expect(milestone).toMatchObject({
      entity: { id: t.late.id },
      inputs: { target_date: dateOffset(-2), open_tasks: [t.open.id] },
      related: [{ id: t.open.id, title: "Beta work" }],
    });
    expect(approval?.entity.id).toBe(t.old.id);
    expect(approval?.inputs).toMatchObject({ days_pending: 6, approval_pending_days: 5 });
  });

  it("uses the project's thresholds and the organization's time zone", async () => {
    const w = await world();
    await seed(w);
    await owner`update projects set settings = ${owner.json({ risk_thresholds: { blocked_days: 7 } })}
      where id = ${w.projectId}`;
    await owner`update organizations set settings = ${owner.json({ time_zone: "Pacific/Kiritimati" })}
      where id = ${w.orgId}`;

    const r = await ok<Risks>(call("GET", `${w.base}/risks`, w.mgr.cookie));
    expect(r.thresholds).toEqual({ blocked_days: 7, approval_pending_days: 5 });
    expect(r.flags.some((f) => f.kind === "task_blocked")).toBe(false);
    expect(r.time_zone).toBe("Pacific/Kiritimati");
    const local = new Intl.DateTimeFormat("en-CA", { timeZone: "Pacific/Kiritimati" }).format(new Date());
    expect(r.today).toBe(local);

    // A stored value the rules refuse falls back to the defaults.
    await owner`update projects set settings = ${owner.json({ risk_thresholds: { blocked_days: 0 } })}
      where id = ${w.projectId}`;
    const fallback = await ok<Risks>(call("GET", `${w.base}/risks`, w.mgr.cookie));
    expect(fallback.thresholds).toEqual({ blocked_days: 3, approval_pending_days: 5 });
  });

  it("is empty for a quiet project and hidden from strangers", async () => {
    const w = await world();
    const r = await ok<Risks>(call("GET", `${w.base}/risks`, w.dev.cookie));
    expect(r.flags).toEqual([]);
    expect(r.rules.every((x) => x.count === 0)).toBe(true);
    expect((await call("GET", `${w.base}/risks`, w.stranger.cookie)).statusCode).toBe(404);
    expect((await call("GET", `${w.base}/risks`)).statusCode).toBe(401);
  });
});
