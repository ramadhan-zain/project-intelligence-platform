// Management view (T-088, R-27, FR-6.6, AC-25; OQ-190 – OQ-193, D-011) against real PostgreSQL: projects side by
// side with health from risk flags, late milestones, client approvals, scope changes and reports; open tasks per
// assignee per project; owners and admins see every project, other members their own; filters and sort.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, move, ok, owner, startServer, stopServer, task, type World, world } from "./planning-world.js";

beforeAll(startServer);
afterAll(stopServer);

interface Management {
  today: string;
  time_zone: string;
  truncated: boolean;
  projects: {
    id: string;
    name: string;
    health: string;
    risk_counts: Record<string, number>;
    late_milestones: number;
    client_approvals: { pending: number; oldest_requested_at: string | null };
    change_requests: { waiting: number; decided_recently: number };
    reports: {
      daily: { id: string; title: string; date: string } | null;
      weekly: { id: string; title: string; date: string } | null;
    };
    progress: { value: number; rule_name: string } | null;
  }[];
  late_milestones: { project: { id: string }; id: string; name: string; open_tasks: number }[];
  allocation: {
    assignee: { id: string; name: string };
    counts: { project_id: string; open: number }[];
    total: number;
  }[];
}

const DAY = 24 * 60 * 60 * 1000;
const dateOffset = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const url = (w: World, query = "") => `/api/organizations/${w.orgId}/management${query}`;

/**
 * Apollo (members only; manager, developer, viewer): an overdue task, a late milestone, a client approval, change
 * requests, reports, tasks assigned to the developer. Borealis (organization-visible, nobody a member): one blocked
 * task, so it is at risk at most. Cassini: quiet.
 */
async function seed(w: World) {
  await task(w, { title: "Late", status: "todo", due_date: dateOffset(-2), assignee_id: w.dev.userId });
  await task(w, { title: "Also mine", assignee_id: w.dev.userId });
  await move(w, await task(w, { title: "Finished", assignee_id: w.dev.userId }), "done");
  await task(w, { title: "Nobody's" });
  await task(w, { title: "Managed", assignee_id: w.mgr.userId });
  const late = await ok<{ id: string }>(
    call("POST", `${w.base}/milestones`, w.mgr.cookie, { name: "Beta", target_date: dateOffset(-3) }),
    201,
  );
  await task(w, { title: "Beta work", milestone_id: late.id });

  await owner`insert into approvals
      (organization_id, project_id, entity_type, entity_id, approval_type, requested_by, created_at)
    values (${w.orgId}, ${w.projectId}, 'deliverable', ${late.id}, 'client', ${w.mgr.userId}, now() - interval '2 days')`;
  await owner`insert into change_requests (organization_id, project_id, code, title, status, created_by)
    values (${w.orgId}, ${w.projectId}, 'CR-1', 'Waiting', 'submitted', ${w.mgr.userId})`;
  const [decided] = await owner<{ id: string }[]>`insert into change_requests
      (organization_id, project_id, code, title, status, created_by)
    values (${w.orgId}, ${w.projectId}, 'CR-2', 'Decided', 'approved', ${w.mgr.userId}) returning id`;
  await owner`insert into approvals (organization_id, project_id, entity_type, entity_id, approval_type, status,
      requested_by, approver_id, decided_at)
    values (${w.orgId}, ${w.projectId}, 'change_request', ${(decided as { id: string }).id}, 'internal', 'approved',
      ${w.mgr.userId}, ${w.o.userId}, now() - interval '3 days')`;
  const [oldDecided] = await owner<{ id: string }[]>`insert into change_requests
      (organization_id, project_id, code, title, status, created_by)
    values (${w.orgId}, ${w.projectId}, 'CR-3', 'Long ago', 'rejected', ${w.mgr.userId}) returning id`;
  await owner`insert into approvals (organization_id, project_id, entity_type, entity_id, approval_type, status,
      requested_by, approver_id, decided_at)
    values (${w.orgId}, ${w.projectId}, 'change_request', ${(oldDecided as { id: string }).id}, 'internal', 'rejected',
      ${w.mgr.userId}, ${w.o.userId}, now() - interval '40 days')`;
  for (const [type, start, title] of [
    ["daily_development_summary", "2026-12-30", "Daily development summary 2026-12-30"],
    ["daily_development_summary", "2026-12-31", "Daily development summary 2026-12-31"],
    ["weekly_project_summary", "2026-12-21", "Weekly project summary 2026-12-21"],
    ["milestone_report", "2026-12-31", "Milestone report 2026-12-31"],
  ]) {
    await owner`insert into documents (organization_id, project_id, title, origin, generator, metadata)
      values (${w.orgId}, ${w.projectId}, ${title as string}, 'generated', 'pip-reports/1',
        ${owner.json({ report_type: type as string, period_start: start as string })})`;
  }

  const borealis = await ok<{ id: string }>(
    call("POST", "/api/projects", w.o.cookie, {
      organization_id: w.orgId,
      name: "Borealis",
      visibility: "organization",
    }),
    201,
  );
  const stuck = await ok<{ id: string; version: number }>(
    call("POST", `/api/projects/${borealis.id}/tasks`, w.o.cookie, {
      title: "Stuck",
      assignee_id: w.o.userId,
    }),
    201,
  );
  await ok(
    call(
      "PATCH",
      `/api/tasks/${stuck.id}`,
      w.o.cookie,
      { status: "blocked" },
      { "if-match": String(stuck.version) },
    ),
  );
  await owner`update task_versions set created_at = now() - interval '5 days'
    where task_id = ${stuck.id} and status = 'blocked'`;
  const cassini = await ok<{ id: string }>(
    call("POST", "/api/projects", w.o.cookie, { organization_id: w.orgId, name: "Cassini" }),
    201,
  );
  const archived = await ok<{ id: string; version: number }>(
    call("POST", "/api/projects", w.o.cookie, { organization_id: w.orgId, name: "Dusty" }),
    201,
  );
  await ok(
    call(
      "PATCH",
      `/api/projects/${archived.id}`,
      w.o.cookie,
      { status: "archived" },
      { "if-match": String(archived.version) },
    ),
  );
  return { late, borealis, cassini };
}

describe("management", () => {
  it("shows every project to an owner, worst first, with what gave each its health", async () => {
    const w = await world();
    const t = await seed(w);
    const m = await ok<Management>(call("GET", url(w), w.o.cookie));

    expect(m.time_zone).toBe("UTC");
    expect(m.truncated).toBe(false);
    expect(m.projects.map((p) => [p.name, p.health])).toEqual([
      ["Apollo", "off_track"],
      ["Borealis", "at_risk"],
      ["Cassini", "on_track"],
    ]);
    const [apollo, borealis, cassini] = m.projects;
    expect(apollo?.risk_counts).toEqual({
      task_overdue: 1,
      task_blocked: 0,
      milestone_overdue: 1,
      approval_pending: 0,
    });
    expect(apollo?.late_milestones).toBe(1);
    expect(apollo?.client_approvals.pending).toBe(1);
    expect(apollo?.client_approvals.oldest_requested_at).not.toBeNull();
    expect(apollo?.change_requests).toEqual({ waiting: 1, decided_recently: 1 });
    expect(apollo?.reports.daily).toMatchObject({
      title: "Daily development summary 2026-12-31",
      date: "2026-12-31",
    });
    expect(apollo?.reports.weekly).toMatchObject({ date: "2026-12-21" });
    expect(apollo?.progress).toMatchObject({ rule_name: "Task count" });
    expect(borealis?.risk_counts.task_blocked).toBe(1);
    expect(cassini?.reports).toEqual({ daily: null, weekly: null });
    expect(cassini?.client_approvals).toEqual({ pending: 0, oldest_requested_at: null });

    expect(m.late_milestones).toEqual([
      {
        project: { id: w.projectId, name: "Apollo" },
        id: t.late.id,
        name: "Beta",
        target_date: dateOffset(-3),
        open_tasks: 1,
      },
    ]);

    // D-011: open tasks per assignee per project; done and unassigned ones left out; people by name.
    expect(m.allocation.map((a) => [a.assignee.name, a.counts, a.total])).toEqual([
      ["Dev Developer", [{ project_id: w.projectId, open: 2 }], 2],
      ["Mia Manager", [{ project_id: w.projectId, open: 1 }], 1],
      ["Olive Owner", [{ project_id: t.borealis.id, open: 1 }], 1],
    ]);
  });

  it("filters by health and mine, and sorts by name or target date", async () => {
    const w = await world();
    await seed(w);
    const atRisk = await ok<Management>(call("GET", url(w, "?health=at_risk"), w.o.cookie));
    expect(atRisk.projects.map((p) => p.name)).toEqual(["Borealis"]);
    // Allocation follows the projects shown.
    expect(atRisk.allocation.map((a) => a.assignee.name)).toEqual(["Olive Owner"]);
    expect(atRisk.late_milestones).toEqual([]);

    const best = await ok<Management>(call("GET", url(w, "?sort=-health"), w.o.cookie));
    expect(best.projects.map((p) => p.name)).toEqual(["Cassini", "Borealis", "Apollo"]);
    const byName = await ok<Management>(call("GET", url(w, "?sort=-name"), w.o.cookie));
    expect(byName.projects.map((p) => p.name)).toEqual(["Cassini", "Borealis", "Apollo"]);

    // The owner is a project member of none of them (creating a project adds no project role).
    const mine = await ok<Management>(call("GET", url(w, "?mine=true"), w.mgr.cookie));
    expect(mine.projects.map((p) => p.name)).toEqual(["Apollo"]);
    expect((await call("GET", url(w, "?health=bad"), w.o.cookie)).statusCode).toBe(400);
  });

  it("shows other members only their projects, and strangers nothing (OQ-190)", async () => {
    const w = await world();
    await seed(w);
    for (const who of [w.mgr, w.viewer]) {
      const m = await ok<Management>(call("GET", url(w), who.cookie));
      // Borealis is visible to the whole organization in the project list, but not here.
      expect(m.projects.map((p) => p.name)).toEqual(["Apollo"]);
      expect(m.allocation.map((a) => a.assignee.name)).toEqual(["Dev Developer", "Mia Manager"]);
    }
    expect((await call("GET", url(w), w.stranger.cookie)).statusCode).toBe(404);
    expect((await call("GET", url(w))).statusCode).toBe(401);
  });

  it("says a quiet project is on track, with nothing late and nobody allocated", async () => {
    const w = await world();
    const m = await ok<Management>(call("GET", url(w), w.dev.cookie));
    expect(m.projects).toEqual([expect.objectContaining({ name: "Apollo", health: "on_track" })]);
    expect(m.late_milestones).toEqual([]);
    expect(m.allocation).toEqual([]);
  });
});
