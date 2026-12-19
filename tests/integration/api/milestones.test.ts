// Milestones (T-117, R-19, OQ-107) against real PostgreSQL: list by position with task counts and late flag,
// create and change with project.manage and If-Match, visibility to project readers only.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, move, ok, startServer, stopServer, task, world } from "./planning-world.js";

beforeAll(startServer);
afterAll(stopServer);

interface Milestone {
  id: string;
  name: string;
  position: number;
  status: string;
  task_counts: { done: number; total: number };
  is_late: boolean;
  version: number;
}

describe("milestones", () => {
  it("creates in position order, counts tasks and flags late ones", async () => {
    const w = await world();
    const url = `${w.base}/milestones`;
    const alpha = await ok<Milestone>(
      call("POST", url, w.mgr.cookie, { name: "Alpha", target_date: "2020-01-31" }),
      201,
    );
    const beta = await ok<Milestone>(
      call("POST", url, w.o.cookie, { name: "Beta", target_date: "2999-12-31", status: "active" }),
      201,
    );
    expect(alpha).toMatchObject({ position: 0, status: "planned", is_late: true, version: 1 });
    expect(beta).toMatchObject({ position: 1, is_late: false });

    const done = await task(w, { milestone_id: alpha.id });
    await move(w, done, "done");
    await task(w, { milestone_id: alpha.id });
    const cancelled = await task(w, { milestone_id: alpha.id });
    await move(w, cancelled, "cancelled");

    const list = await ok<{ items: Milestone[] }>(call("GET", url, w.viewer.cookie));
    expect(list.items.map((m) => m.name)).toEqual(["Alpha", "Beta"]);
    expect(list.items[0]).toMatchObject({ task_counts: { done: 1, total: 2 }, is_late: true });
    expect(list.items[1]).toMatchObject({ task_counts: { done: 0, total: 0 } });

    const active = await ok<{ items: Milestone[] }>(call("GET", `${url}?status=active`, w.viewer.cookie));
    expect(active.items.map((m) => m.name)).toEqual(["Beta"]);
  });

  it("changes a milestone with If-Match; completing it clears the late flag", async () => {
    const w = await world();
    const url = `${w.base}/milestones`;
    const m = await ok<Milestone>(
      call("POST", url, w.mgr.cookie, { name: "Gamma", target_date: "2020-06-01" }),
      201,
    );

    const changed = await ok<Milestone>(
      call(
        "PATCH",
        `${url}/${m.id}`,
        w.mgr.cookie,
        { status: "completed", position: 5 },
        { "if-match": "1" },
      ),
    );
    expect(changed).toMatchObject({ status: "completed", position: 5, is_late: false, version: 2 });

    const stale = await call("PATCH", `${url}/${m.id}`, w.mgr.cookie, { name: "Old" }, { "if-match": "1" });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "version_conflict", current: { version: 2, name: "Gamma" } });

    expect((await call("PATCH", `${url}/${m.id}`, w.mgr.cookie, { name: "x" })).statusCode).toBe(400);
    expect(
      (await call("PATCH", `${url}/${crypto.randomUUID()}`, w.mgr.cookie, { name: "x" }, { "if-match": "1" }))
        .statusCode,
    ).toBe(404);
  });

  it("lets only managers, owners and admins write; project readers read; strangers see nothing", async () => {
    const w = await world();
    const url = `${w.base}/milestones`;
    for (const who of [w.dev, w.viewer]) {
      expect((await call("POST", url, who.cookie, { name: "No" })).statusCode).toBe(403);
    }
    const m = await ok<Milestone>(call("POST", url, w.mgr.cookie, { name: "Yes" }), 201);
    expect(
      (await call("PATCH", `${url}/${m.id}`, w.dev.cookie, { name: "No" }, { "if-match": "1" })).statusCode,
    ).toBe(403);
    expect((await call("GET", url, w.stranger.cookie)).statusCode).toBe(404);
    expect((await call("POST", url, w.stranger.cookie, { name: "No" })).statusCode).toBe(404);
    expect((await call("POST", url, w.mgr.cookie, { name: "" })).statusCode).toBe(400);
  });
});
