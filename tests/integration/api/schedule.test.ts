// Schedule (T-117, R-20, FR-5.13, OQ-035) against real PostgreSQL: bar start from start_date, else the first move
// to in_progress, else none; dependency edges; filters; pages of 100; project readers only.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, move, ok, startServer, stopServer, task, world } from "./planning-world.js";

beforeAll(startServer);
afterAll(stopServer);

interface ScheduleTask {
  id: string;
  title: string;
  milestone_id: string | null;
  start: string | null;
  due: string | null;
  start_derivation: string;
  is_blocked: boolean;
  version: number;
  source: { type: string };
}
interface Schedule {
  items: ScheduleTask[];
  total: number;
  next_cursor: string | null;
  dependencies: { blocking_task_id: string; blocked_task_id: string }[];
}

const today = () => new Date().toISOString().slice(0, 10);

describe("schedule", () => {
  it("derives each bar's start and returns the dependency edges", async () => {
    const w = await world();
    const m = await ok<{ id: string }>(
      call("POST", `${w.base}/milestones`, w.mgr.cookie, { name: "M1" }),
      201,
    );
    const planned = await task(w, {
      title: "Planned",
      start_date: "2026-01-05",
      due_date: "2026-01-20",
      milestone_id: m.id,
    });
    const started = await task(w, { title: "Started", due_date: "2026-02-01", milestone_id: m.id });
    await move(w, started, "in_progress", "in_review");
    const marker = await task(w, { title: "Marker", due_date: "2026-03-01" });
    const unscheduled = await task(w, { title: "Unscheduled" });
    const cancelled = await task(w, { title: "Dropped" });
    await move(w, cancelled, "cancelled");
    await ok(
      call("POST", `/api/tasks/${started.id}/dependencies`, w.dev.cookie, { blocking_task_id: planned.id }),
    );

    const s = await ok<Schedule>(call("GET", `${w.base}/schedule`, w.viewer.cookie));
    const by = Object.fromEntries(s.items.map((t) => [t.title, t]));
    expect(Object.keys(by)).not.toContain("Dropped");
    expect(by.Planned).toMatchObject({
      start: "2026-01-05",
      due: "2026-01-20",
      start_derivation: "start_date",
    });
    expect(by.Started).toMatchObject({
      start: today(),
      due: "2026-02-01",
      start_derivation: "first_in_progress",
    });
    expect(by.Marker).toMatchObject({ start: null, due: "2026-03-01", start_derivation: "none" });
    expect(by.Unscheduled).toMatchObject({ start: null, due: null, start_derivation: "none" });
    expect(by.Planned?.source.type).toBe("platform");
    // Milestone groups first, then tasks without a milestone.
    expect(s.items.slice(0, 2).map((t) => t.milestone_id)).toEqual([m.id, m.id]);
    expect(s.dependencies).toEqual([{ blocking_task_id: planned.id, blocked_task_id: started.id }]);
    // Held by an open blocker; the version is the task's, for a dragged bar's If-Match (T-078).
    expect(by.Started?.is_blocked).toBe(true);
    expect(by.Planned?.is_blocked).toBe(false);
    expect(by.Started?.version).toBeGreaterThanOrEqual(3);
    expect(s.total).toBe(4);

    const withCancelled = await ok<Schedule>(
      call("GET", `${w.base}/schedule?status=cancelled`, w.viewer.cookie),
    );
    expect(withCancelled.items.map((t) => t.title)).toEqual(["Dropped"]);
    const noMilestone = await ok<Schedule>(
      call("GET", `${w.base}/schedule?milestone_id=none`, w.viewer.cookie),
    );
    expect(noMilestone.items.map((t) => t.id).sort()).toEqual([marker.id, unscheduled.id].sort());
    const inMilestone = await ok<Schedule>(
      call("GET", `${w.base}/schedule?milestone_id=${m.id}`, w.viewer.cookie),
    );
    expect(inMilestone.total).toBe(2);
  });

  it("takes the board's filters: search, priority, type, label, blocked, agent (T-078)", async () => {
    const w = await world();
    const urgent = await task(w, { title: "Urgent bug", priority: "urgent", type: "bug", labels: ["api"] });
    const calm = await task(w, { title: "Calm chore", priority: "low" });
    await ok(
      call("POST", `/api/tasks/${calm.id}/dependencies`, w.dev.cookie, { blocking_task_id: urgent.id }),
    );
    const titles = async (query: string) =>
      (await ok<Schedule>(call("GET", `${w.base}/schedule?${query}`, w.viewer.cookie))).items.map(
        (t) => t.title,
      );
    expect(await titles("q=urgent")).toEqual(["Urgent bug"]);
    expect(await titles("priority=low")).toEqual(["Calm chore"]);
    expect(await titles("type=bug")).toEqual(["Urgent bug"]);
    expect(await titles("label=api")).toEqual(["Urgent bug"]);
    expect(await titles("blocked=true")).toEqual(["Calm chore"]);
    expect(await titles("agent=true")).toEqual([]);
  });

  it("filters by assignee and pages", async () => {
    const w = await world();
    for (let i = 0; i < 3; i += 1) await task(w, { title: `Mine ${i}`, assignee_id: w.dev.userId });
    await task(w, { title: "Nobody's" });
    const mine = await ok<Schedule>(call("GET", `${w.base}/schedule?assignee=me&limit=2`, w.dev.cookie));
    expect(mine.items).toHaveLength(2);
    expect(mine.total).toBe(3);
    const rest = await ok<Schedule>(
      call("GET", `${w.base}/schedule?assignee=me&limit=2&cursor=${mine.next_cursor}`, w.dev.cookie),
    );
    expect(rest.items).toHaveLength(1);
    expect(rest.next_cursor).toBeNull();
    const none = await ok<Schedule>(call("GET", `${w.base}/schedule?assignee=none`, w.dev.cookie));
    expect(none.items.map((t) => t.title)).toEqual(["Nobody's"]);
    expect((await call("GET", `${w.base}/schedule?limit=101`, w.dev.cookie)).statusCode).toBe(400);
  });

  it("is hidden from a stranger", async () => {
    const w = await world();
    expect((await call("GET", `${w.base}/schedule`, w.stranger.cookie)).statusCode).toBe(404);
  });
});
