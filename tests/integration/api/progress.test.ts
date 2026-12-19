// Progress (T-117, R-21, FR-6.7, AC-13, OQ-006, OQ-107, OQ-108) against real PostgreSQL: the figure with its
// rule and inputs, changed by the project's rule; tiles, milestones, blocked list, weekly trend, explain; the
// project body's `progress`; project readers only.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, move, ok, startServer, stopServer, task, type World, world } from "./planning-world.js";

beforeAll(startServer);
afterAll(stopServer);

interface Progress {
  rule: { id: string; name: string; formula: string; options: { weights?: Record<string, number> } };
  value: number | null;
  inputs: Record<string, unknown>;
  counted_task_ids?: string[];
  tiles: Record<string, number>;
  milestones: { id: string; done: number; total: number; is_late: boolean }[];
  blocked: { id: string; title: string; blocked_by: { id: string }[] }[];
  blocked_total: number;
  trend: { week: string; done: number }[];
}

/** done (urgent), done (low), in progress (high), todo, blocked, cancelled, and a todo held by the in-progress one. */
async function seed(w: World) {
  const m = await ok<{ id: string }>(call("POST", `${w.base}/milestones`, w.mgr.cookie, { name: "M1" }), 201);
  const doneUrgent = await move(
    w,
    await task(w, { title: "A", priority: "urgent", milestone_id: m.id }),
    "done",
  );
  const doneLow = await move(w, await task(w, { title: "B", priority: "low" }), "done");
  const inProgress = await move(
    w,
    await task(w, { title: "C", priority: "high", milestone_id: m.id }),
    "in_progress",
  );
  const todo = await task(w, { title: "D" });
  const blocked = await move(w, await task(w, { title: "E" }), "blocked");
  const cancelled = await move(w, await task(w, { title: "F" }), "cancelled");
  const waiting = await task(w, { title: "G" });
  await ok(
    call("POST", `/api/tasks/${waiting.id}/dependencies`, w.dev.cookie, { blocking_task_id: inProgress.id }),
  );
  return { m, doneUrgent, doneLow, inProgress, todo, blocked, cancelled, waiting };
}

describe("progress", () => {
  it("reports the figure with the default rule, inputs, tiles, milestones, blocked list and trend", async () => {
    const w = await world();
    const t = await seed(w);
    const p = await ok<Progress>(call("GET", `${w.base}/progress`, w.viewer.cookie));

    expect(p.rule).toMatchObject({ id: "task_count", name: "Task count", options: {} });
    expect(p.rule.formula).toContain("cancelled");
    expect(p.value).toBeCloseTo(2 / 6);
    expect(p.inputs).toEqual({ done: 2, total: 7, cancelled_excluded: 1, counted: 6 });
    expect(p.counted_task_ids).toBeUndefined();
    expect(p.tiles).toEqual({ done: 2, in_progress: 1, ready: 1, blocked: 1, waiting: 1 });
    expect(p.milestones).toEqual([
      expect.objectContaining({ id: t.m.id, done: 1, total: 2, is_late: false }),
    ]);
    expect(p.blocked.map((b) => b.title).sort()).toEqual(["E", "G"]);
    expect(p.blocked.find((b) => b.title === "G")?.blocked_by).toEqual([{ id: t.inProgress.id, title: "C" }]);
    expect(p.blocked_total).toBe(2);
    expect(p.trend).toHaveLength(12);
    expect(p.trend.at(-1)?.done).toBe(2);
    expect(p.trend.slice(0, 11).every((week) => week.done === 0)).toBe(true);
    // Weeks start on Monday.
    expect(new Date(`${p.trend.at(-1)?.week}T00:00:00Z`).getUTCDay()).toBe(1);

    const explained = await ok<Progress>(call("GET", `${w.base}/progress?explain=1`, w.viewer.cookie));
    expect(explained.counted_task_ids?.sort()).toEqual(
      [t.doneUrgent, t.doneLow, t.inProgress, t.todo, t.blocked, t.waiting].map((x) => x.id).sort(),
    );

    const project = await ok<{ progress: { value: number; rule_name: string } }>(
      call("GET", w.base, w.viewer.cookie),
    );
    expect(project.progress.rule_name).toBe("Task count");
    expect(project.progress.value).toBeCloseTo(2 / 6);
  });

  it("changes the figure and its inputs when the project's rule changes (AC-13)", async () => {
    const w = await world();
    await seed(w);
    const project = await ok<{ version: number; settings: object }>(call("GET", w.base, w.mgr.cookie));
    expect(project.settings).toEqual({});

    const weights = { low: 1, medium: 2, high: 3, urgent: 5, none: 2 };
    const changed = await ok<{ settings: object; version: number; progress: { rule_name: string } }>(
      call(
        "PATCH",
        w.base,
        w.mgr.cookie,
        { settings: { progress_rule: { rule: "priority_weighted", weights: { urgent: 5 } } } },
        { "if-match": String(project.version) },
      ),
    );
    expect(changed.settings).toEqual({
      progress_rule: { rule: "priority_weighted", weights: { urgent: 5 } },
    });
    expect(changed.progress.rule_name).toBe("Priority-weighted");

    const p = await ok<Progress>(call("GET", `${w.base}/progress`, w.viewer.cookie));
    expect(p.rule).toMatchObject({ id: "priority_weighted", options: { weights } });
    // Counted: urgent 5 + low 1 + high 3 + three without priority 2 each = 15; done: 5 + 1 = 6.
    expect(p.inputs).toMatchObject({ done: 2, counted: 6, counted_weight: 15, done_weight: 6, weights });
    expect(p.value).toBeCloseTo(6 / 15);

    // Back to the default.
    await ok(
      call(
        "PATCH",
        w.base,
        w.mgr.cookie,
        { settings: { progress_rule: null } },
        { "if-match": String(changed.version) },
      ),
    );
    expect((await ok<Progress>(call("GET", `${w.base}/progress`, w.viewer.cookie))).rule.id).toBe(
      "task_count",
    );
  });

  it("narrows to one milestone; only managers change the rule; strangers see nothing", async () => {
    const w = await world();
    const t = await seed(w);
    const p = await ok<Progress>(call("GET", `${w.base}/progress?milestone_id=${t.m.id}`, w.viewer.cookie));
    expect(p.inputs).toEqual({ done: 1, total: 2, cancelled_excluded: 0, counted: 2 });
    expect(p.milestones.map((m) => m.id)).toEqual([t.m.id]);
    expect(
      (await call("GET", `${w.base}/progress?milestone_id=${crypto.randomUUID()}`, w.viewer.cookie))
        .statusCode,
    ).toBe(404);

    const project = await ok<{ version: number }>(call("GET", w.base, w.dev.cookie));
    const refused = await call(
      "PATCH",
      w.base,
      w.dev.cookie,
      { settings: { progress_rule: { rule: "priority_weighted" } } },
      { "if-match": String(project.version) },
    );
    expect(refused.statusCode).toBe(403);
    const invalid = await call(
      "PATCH",
      w.base,
      w.mgr.cookie,
      { settings: { progress_rule: { rule: "lines_of_code" } } },
      { "if-match": String(project.version) },
    );
    expect(invalid.statusCode).toBe(400);
    expect((await call("GET", `${w.base}/progress`, w.stranger.cookie)).statusCode).toBe(404);
  });
});
