// Project contract schemas (T-032, FR-1.3, FR-1.4, OQ-071–OQ-073).
import {
  AddProjectMemberBody,
  CreateProjectBody,
  ListProjectsQuery,
  PROJECT_ROLES,
  PROJECT_STATUSES,
  PROJECT_VISIBILITIES,
  RISK_THRESHOLD_DEFAULTS,
  UpdateProjectBody,
} from "@pip/contracts";
import * as db from "@pip/db";
import { DEFAULT_RISK_THRESHOLDS } from "@pip/domain";
import { describe, expect, it } from "vitest";

const ORG = "6f1c2f0e-8a4b-4c55-9a1e-0d2b3c4d5e6f";
const USER = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

describe("CreateProjectBody (FR-1.3)", () => {
  it("defaults status and visibility", () => {
    expect(CreateProjectBody.parse({ organization_id: ORG, name: "  Apollo  " })).toEqual({
      organization_id: ORG,
      name: "Apollo",
      status: "planned",
      visibility: "organization",
    });
  });

  it("takes every FR-1.3 field", () => {
    const body = {
      organization_id: ORG,
      name: "Apollo",
      description: "Moonshot",
      status: "active",
      visibility: "members",
      project_manager_id: USER,
      start_date: "2026-01-05",
      target_date: "2026-06-30",
    };
    expect(CreateProjectBody.parse(body)).toEqual(body);
  });

  it.each([
    ["an empty name", { name: "   " }],
    ["a name over 100 characters", { name: "x".repeat(101) }],
    ["an unknown status", { status: "deleted" }],
    ["an unknown visibility", { visibility: "public" }],
    ["a project manager that is not a uuid", { project_manager_id: "olive" }],
    ["a date that is not a calendar date", { start_date: "2026-02-30" }],
    ["a target date before the start date", { start_date: "2026-03-01", target_date: "2026-02-28" }],
  ])("rejects %s", (_label, over) => {
    expect(CreateProjectBody.safeParse({ organization_id: ORG, name: "Apollo", ...over }).success).toBe(
      false,
    );
  });

  it("names target_date when the dates are out of order", () => {
    const result = CreateProjectBody.safeParse({
      organization_id: ORG,
      name: "Apollo",
      start_date: "2026-03-01",
      target_date: "2026-02-28",
    });
    expect(result.error?.issues[0]?.path).toEqual(["target_date"]);
  });
});

describe("UpdateProjectBody", () => {
  it("needs at least one field", () => {
    expect(UpdateProjectBody.safeParse({}).success).toBe(false);
  });

  it("clears optional fields with null", () => {
    expect(UpdateProjectBody.parse({ description: null, project_manager_id: null })).toEqual({
      description: null,
      project_manager_id: null,
    });
  });

  it("checks the order of the dates it is given", () => {
    expect(UpdateProjectBody.safeParse({ start_date: "2026-03-01", target_date: "2026-01-01" }).success).toBe(
      false,
    );
    expect(UpdateProjectBody.safeParse({ target_date: "2026-01-01" }).success).toBe(true);
  });
});

describe("ListProjectsQuery", () => {
  it("needs the organization and sorts by last activity, newest first", () => {
    expect(ListProjectsQuery.safeParse({}).success).toBe(false);
    expect(ListProjectsQuery.parse({ organization_id: ORG })).toMatchObject({
      sort: "-last_activity_at",
      limit: 50,
    });
  });

  it("parses repeated statuses and the mine flag", () => {
    expect(ListProjectsQuery.parse({ organization_id: ORG, status: "active", mine: "true" })).toMatchObject({
      status: ["active"],
      mine: "true",
    });
  });
});

describe("AddProjectMemberBody (FR-1.4, OQ-072)", () => {
  it("takes a user and a role", () => {
    expect(AddProjectMemberBody.parse({ user_id: USER, role: "developer" })).toEqual({
      user_id: USER,
      role: "developer",
    });
  });

  it("never gives the share-only client role", () => {
    expect(AddProjectMemberBody.safeParse({ user_id: USER, role: "client" }).success).toBe(false);
  });
});

describe("project value lists match the database", () => {
  it("uses the same values as @pip/db", () => {
    expect(PROJECT_ROLES).toEqual(db.PROJECT_ROLES);
    expect(PROJECT_STATUSES).toEqual(db.PROJECT_STATUSES);
    expect(PROJECT_VISIBILITIES).toEqual(db.PROJECT_VISIBILITIES);
  });
});

// T-129 (OQ-098, OQ-191): the thresholds a project manager sets, and the defaults the settings screen shows.
describe("risk thresholds", () => {
  it("takes whole days 1–365 or null, known names only", () => {
    const parse = (risk_thresholds: unknown) =>
      UpdateProjectBody.safeParse({ settings: { risk_thresholds } }).success;
    expect(parse({ blocked_days: 1, approval_pending_days: 365 })).toBe(true);
    expect(parse({ blocked_days: null })).toBe(true);
    expect(parse(null)).toBe(true);
    for (const bad of [
      { blocked_days: 0 },
      { blocked_days: 366 },
      { blocked_days: 1.5 },
      { overdue_days: 2 },
    ]) {
      expect(parse(bad)).toBe(false);
    }
  });

  it("shows the defaults @pip/domain judges by", () => {
    expect(RISK_THRESHOLD_DEFAULTS).toEqual(DEFAULT_RISK_THRESHOLDS);
  });
});
