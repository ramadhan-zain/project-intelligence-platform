// Reports across projects (T-094, R-28, FR-12.5, AC-25; OQ-194 – OQ-197) against real PostgreSQL: the FR-12.3
// reports of the projects the caller sees (owners and admins every project, other members their own, archived left
// out), never the FR-11.6 living documents nor a deleted report; filters, order and paging.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, ok, owner, startServer, stopServer, type World, world } from "./planning-world.js";

beforeAll(startServer);
afterAll(stopServer);

interface ReportList {
  items: {
    id: string;
    title: string;
    report_type: string;
    period_start: string;
    period_end: string;
    time_zone: string;
    project: { id: string; name: string };
    updated_at: string;
  }[];
  next_cursor: string | null;
  total: number;
  projects: { id: string; name: string }[];
  truncated: boolean;
}

const url = (w: World, query = "") => `/api/organizations/${w.orgId}/reports${query}`;

async function report(
  w: World,
  projectId: string,
  type: string,
  start: string,
  end = start,
  extra: { deleted?: boolean } = {},
) {
  const [row] = await owner<{ id: string }[]>`insert into documents
      (organization_id, project_id, title, origin, generator, visibility, external_id, metadata, deleted_at)
    values (${w.orgId}, ${projectId}, ${`${type} ${start}`}, 'generated', 'pip-reports/1', 'project',
      ${`report:${type}:${start}`},
      ${owner.json({ report_type: type, period_start: start, period_end: end, time_zone: "Europe/Berlin" })},
      ${extra.deleted ? new Date() : null})
    returning id`;
  return (row as { id: string }).id;
}

async function project(w: World, name: string, visibility = "members") {
  return ok<{ id: string; version: number }>(
    call("POST", "/api/projects", w.o.cookie, { organization_id: w.orgId, name, visibility }),
    201,
  );
}

/**
 * Apollo (the world's project; the developer is a member) and Borealis (members only, the developer added) hold
 * reports; Cassini (organization-visible, the developer no member) too. Dusty is archived with a report. Apollo also
 * has a living document and a deleted report, neither listed.
 */
async function seed(w: World) {
  const borealis = await project(w, "Borealis");
  await owner`insert into project_members (organization_id, project_id, user_id, role)
    values (${w.orgId}, ${borealis.id}, ${w.dev.userId}, 'developer')`;
  const cassini = await project(w, "Cassini", "organization");
  const dusty = await project(w, "Dusty");

  await report(w, w.projectId, "daily_development_summary", "2026-12-30");
  await report(w, w.projectId, "qa_status_report", "2026-12-31");
  await report(w, w.projectId, "daily_development_summary", "2026-12-31");
  await report(w, w.projectId, "weekly_project_summary", "2026-12-21", "2026-12-27");
  await report(w, w.projectId, "milestone_report", "2026-12-29", "2026-12-29", { deleted: true });
  await owner`insert into documents
      (organization_id, project_id, title, type, origin, generator, visibility, external_id, metadata)
    values (${w.orgId}, ${w.projectId}, 'Project overview', 'overview', 'generated', 'pip-reports/1', 'project',
      'generated:project_overview', '{}'::jsonb)`;
  await report(w, borealis.id, "daily_development_summary", "2026-12-31");
  await report(w, cassini.id, "daily_development_summary", "2026-12-31");
  await report(w, dusty.id, "daily_development_summary", "2026-12-31");
  await ok(
    call(
      "PATCH",
      `/api/projects/${dusty.id}`,
      w.o.cookie,
      { status: "archived" },
      { "if-match": String(dusty.version) },
    ),
  );
  return { borealis, cassini, dusty };
}

describe("reports across projects", () => {
  it("shows an owner the reports of every project, newest period first, no living document or deleted one", async () => {
    const w = await world();
    const t = await seed(w);
    const r = await ok<ReportList>(call("GET", url(w), w.o.cookie));

    expect(r.truncated).toBe(false);
    expect(r.projects.map((p) => p.name)).toEqual(["Apollo", "Borealis", "Cassini"]);
    expect(r.total).toBe(6);
    expect(r.next_cursor).toBeNull();
    expect(r.items.map((i) => [i.period_start, i.project.name, i.report_type])).toEqual([
      ["2026-12-31", "Apollo", "daily_development_summary"],
      ["2026-12-31", "Apollo", "qa_status_report"],
      ["2026-12-31", "Borealis", "daily_development_summary"],
      ["2026-12-31", "Cassini", "daily_development_summary"],
      ["2026-12-30", "Apollo", "daily_development_summary"],
      ["2026-12-21", "Apollo", "weekly_project_summary"],
    ]);
    const weekly = r.items.at(-1);
    expect(weekly).toMatchObject({ period_end: "2026-12-27", time_zone: "Europe/Berlin" });
    expect(r.items.some((i) => i.project.id === t.dusty.id)).toBe(false);
  });

  it("shows a member with 2 of 3 projects exactly those 2 (AC-25, OQ-194)", async () => {
    const w = await world();
    const t = await seed(w);
    const r = await ok<ReportList>(call("GET", url(w), w.dev.cookie));

    expect(r.projects.map((p) => p.name)).toEqual(["Apollo", "Borealis"]);
    expect(new Set(r.items.map((i) => i.project.name))).toEqual(new Set(["Apollo", "Borealis"]));
    expect(r.total).toBe(5);

    // Naming a project outside their grants gives nothing, as if it had no report.
    const asked = await ok<ReportList>(call("GET", url(w, `?project=${t.cassini.id}`), w.dev.cookie));
    expect(asked.items).toEqual([]);
    expect(asked.total).toBe(0);

    // A member of none of them sees none; a stranger to the organization is refused as if it did not exist.
    await owner`insert into organization_members (organization_id, user_id, role, status)
      values (${w.orgId}, ${w.stranger.userId}, 'member', 'active')`;
    const none = await ok<ReportList>(call("GET", url(w), w.stranger.cookie));
    expect(none).toMatchObject({ items: [], total: 0, projects: [] });
  });

  it("refuses a caller outside the organization", async () => {
    const w = await world();
    expect((await call("GET", url(w), w.stranger.cookie)).statusCode).toBe(404);
  });

  it("filters by project, type and period, and pages with the cursor (OQ-196)", async () => {
    const w = await world();
    const t = await seed(w);

    const byProject = await ok<ReportList>(call("GET", url(w, `?project=${t.borealis.id}`), w.o.cookie));
    expect(byProject.items.map((i) => i.project.name)).toEqual(["Borealis"]);

    const byType = await ok<ReportList>(
      call("GET", url(w, "?type=weekly_project_summary&type=qa_status_report"), w.o.cookie),
    );
    expect(byType.items.map((i) => i.report_type)).toEqual(["qa_status_report", "weekly_project_summary"]);

    // The weekly summary's period (21 – 27 Dec) overlaps 25 – 30 Dec; the daily reports of the 31st do not.
    const byPeriod = await ok<ReportList>(call("GET", url(w, "?from=2026-12-25&to=2026-12-30"), w.o.cookie));
    expect(byPeriod.items.map((i) => [i.period_start, i.report_type])).toEqual([
      ["2026-12-30", "daily_development_summary"],
      ["2026-12-21", "weekly_project_summary"],
    ]);

    const first = await ok<ReportList>(call("GET", url(w, "?limit=4"), w.o.cookie));
    expect(first.items).toHaveLength(4);
    expect(first.total).toBe(6);
    expect(first.next_cursor).not.toBeNull();
    const second = await ok<ReportList>(
      call("GET", url(w, `?limit=4&cursor=${first.next_cursor as string}`), w.o.cookie),
    );
    expect(second.items.map((i) => i.report_type)).toEqual([
      "daily_development_summary",
      "weekly_project_summary",
    ]);
    expect(second.next_cursor).toBeNull();

    expect((await call("GET", url(w, "?type=project_overview"), w.o.cookie)).statusCode).toBe(400);
  });
});
