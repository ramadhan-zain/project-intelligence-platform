// Delivery-risk flags (T-018, FR-6.7, OQ-014, OQ-097, OQ-098) and project health (T-088, OQ-192).

import {
  DEFAULT_RISK_THRESHOLDS,
  detectRisks,
  projectHealth,
  RISK_RULES,
  RiskConfigError,
  type RiskTask,
  riskThresholds,
} from "@pip/domain";
import { describe, expect, it } from "vitest";

const TODAY = "2027-03-10";
const NOW = "2027-03-10T12:00:00Z";
const task = (id: string, extra: Partial<RiskTask> = {}): RiskTask => ({
  id,
  status: "todo",
  dueDate: null,
  milestoneId: null,
  blockedSince: null,
  ...extra,
});

describe("task_overdue", () => {
  it("flags open tasks due before today; due today, done and cancelled are not overdue", () => {
    const flags = detectRisks({
      today: TODAY,
      now: NOW,
      tasks: [
        task("late", { dueDate: "2027-03-09", status: "in_progress" }),
        task("today", { dueDate: TODAY }),
        task("done", { dueDate: "2027-03-01", status: "done" }),
        task("cancelled", { dueDate: "2027-03-01", status: "cancelled" }),
        task("undated"),
      ],
    });
    expect(flags).toEqual([
      {
        kind: "task_overdue",
        entityType: "task",
        entityId: "late",
        rule: RISK_RULES.task_overdue,
        inputs: { due_date: "2027-03-09", today: TODAY, status: "in_progress" },
      },
    ]);
  });
});

describe("task_blocked", () => {
  it("flags tasks blocked strictly more than the threshold", () => {
    const flags = detectRisks({
      today: TODAY,
      now: NOW,
      tasks: [
        task("long", { status: "blocked", blockedSince: "2027-03-07T11:59:59Z" }),
        task("exact", { status: "blocked", blockedSince: "2027-03-07T12:00:00Z" }),
        task("unknown", { status: "blocked" }),
        task("unblocked", { status: "todo", blockedSince: "2027-01-01T00:00:00Z" }),
      ],
    });
    expect(flags).toEqual([
      {
        kind: "task_blocked",
        entityType: "task",
        entityId: "long",
        rule: RISK_RULES.task_blocked,
        inputs: { blocked_since: "2027-03-07T11:59:59Z", days_blocked: 3, blocked_days: 3 },
      },
    ]);
  });

  it("uses the project's threshold", () => {
    const flags = detectRisks({
      today: TODAY,
      now: NOW,
      tasks: [task("t", { status: "blocked", blockedSince: "2027-03-09T00:00:00Z" })],
      thresholds: riskThresholds({ blocked_days: 1 }),
    });
    expect(flags.map((f) => f.entityId)).toEqual(["t"]);
  });
});

describe("milestone_overdue", () => {
  it("flags a passed milestone with open tasks, naming them", () => {
    const flags = detectRisks({
      today: TODAY,
      now: NOW,
      tasks: [
        task("open", { milestoneId: "m1" }),
        task("finished", { milestoneId: "m1", status: "done" }),
        task("other", { milestoneId: "m2", status: "done" }),
      ],
      milestones: [
        { id: "m1", targetDate: "2027-03-01", status: "active" },
        { id: "m2", targetDate: "2027-03-01", status: "active" },
        { id: "m3", targetDate: TODAY, status: "active" },
        { id: "m4", targetDate: "2027-03-01", status: "cancelled" },
        { id: "m5", targetDate: null, status: "planned" },
      ],
    });
    expect(flags).toEqual([
      {
        kind: "milestone_overdue",
        entityType: "milestone",
        entityId: "m1",
        rule: RISK_RULES.milestone_overdue,
        inputs: { target_date: "2027-03-01", today: TODAY, open_tasks: ["open"] },
      },
    ]);
  });
});

describe("approval_pending", () => {
  it("flags approvals pending more than the threshold", () => {
    const flags = detectRisks({
      today: TODAY,
      now: NOW,
      tasks: [],
      approvals: [
        { id: "old", status: "pending", requestedAt: "2027-03-01T00:00:00Z" },
        { id: "recent", status: "pending", requestedAt: "2027-03-06T00:00:00Z" },
        { id: "decided", status: "approved", requestedAt: "2027-01-01T00:00:00Z" },
      ],
    });
    expect(flags).toEqual([
      {
        kind: "approval_pending",
        entityType: "approval",
        entityId: "old",
        rule: RISK_RULES.approval_pending,
        inputs: { requested_at: "2027-03-01T00:00:00Z", days_pending: 9, approval_pending_days: 5 },
      },
    ]);
  });
});

describe("flag order and thresholds (OQ-098)", () => {
  it("orders flags by kind, then input order", () => {
    const flags = detectRisks({
      today: TODAY,
      now: NOW,
      tasks: [
        task("b", { status: "blocked", blockedSince: "2027-01-01T00:00:00Z", dueDate: "2027-01-01" }),
        task("a", { dueDate: "2027-02-01", milestoneId: "m" }),
      ],
      milestones: [{ id: "m", targetDate: "2027-02-01", status: "active" }],
    });
    expect(flags.map((f) => `${f.kind}:${f.entityId}`)).toEqual([
      "task_overdue:b",
      "task_overdue:a",
      "task_blocked:b",
      "milestone_overdue:m",
    ]);
  });

  it("merges stored overrides into the defaults and refuses bad ones", () => {
    expect(riskThresholds(undefined)).toEqual(DEFAULT_RISK_THRESHOLDS);
    expect(riskThresholds(null)).toEqual(DEFAULT_RISK_THRESHOLDS);
    expect(riskThresholds({ approval_pending_days: 10 })).toEqual({
      blocked_days: 3,
      approval_pending_days: 10,
    });
    for (const bad of [
      [],
      "3",
      { blocked_days: 0 },
      { blocked_days: 1.5 },
      { blocked_days: 366 },
      { stale: 2 },
    ]) {
      expect(() => riskThresholds(bad)).toThrow(RiskConfigError);
    }
  });
});

describe("projectHealth (OQ-192)", () => {
  it("is on track with no flag", () => {
    expect(projectHealth([])).toBe("on_track");
  });
  it("is at risk with only blocked tasks or waiting approvals", () => {
    expect(projectHealth([{ kind: "task_blocked" }])).toBe("at_risk");
    expect(projectHealth([{ kind: "approval_pending" }, { kind: "task_blocked" }])).toBe("at_risk");
  });
  it("is off track with any overdue task or milestone", () => {
    expect(projectHealth([{ kind: "task_blocked" }, { kind: "task_overdue" }])).toBe("off_track");
    expect(projectHealth([{ kind: "milestone_overdue" }])).toBe("off_track");
  });
});
