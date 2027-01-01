// Delivery-risk flags (T-018): FR-6.7, BR-016. Flags and thresholds: OQ-014, OQ-097, OQ-098.
// Deterministic: the same input gives the same flags, each with the rule and the inputs that raised it.
// Inputs are dates and statuses only: never commits, lines or any other Git activity (BR-008).
import { FINISHED_STATUSES, type TaskStatus } from "./progress.js";

export const RISK_KINDS = ["task_overdue", "task_blocked", "milestone_overdue", "approval_pending"] as const;
export type RiskKind = (typeof RISK_KINDS)[number];

export const RISK_RULES: Readonly<Record<RiskKind, string>> = {
  task_overdue: "due date passed and the task is not done or cancelled",
  task_blocked: "blocked for more than blocked_days days",
  milestone_overdue: "target date passed with tasks not done or cancelled",
  approval_pending: "approval pending for more than approval_pending_days days",
};

/** Per-project thresholds in days (OQ-098). */
export interface RiskThresholds {
  blocked_days: number;
  approval_pending_days: number;
}
export const DEFAULT_RISK_THRESHOLDS: RiskThresholds = { blocked_days: 3, approval_pending_days: 5 };

export class RiskConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RiskConfigError";
  }
}

/** The defaults with a project's stored overrides (OQ-098); unknown keys and values out of 1 – 365 throw. */
export function riskThresholds(overrides: unknown): RiskThresholds {
  if (overrides === undefined || overrides === null) return { ...DEFAULT_RISK_THRESHOLDS };
  if (typeof overrides !== "object" || Array.isArray(overrides)) {
    throw new RiskConfigError("risk thresholds must be an object");
  }
  const merged: RiskThresholds = { ...DEFAULT_RISK_THRESHOLDS };
  for (const [key, value] of Object.entries(overrides)) {
    if (!(key in DEFAULT_RISK_THRESHOLDS)) throw new RiskConfigError(`unknown threshold: ${key}`);
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 365) {
      throw new RiskConfigError(`${key} must be a whole number of days from 1 to 365`);
    }
    merged[key as keyof RiskThresholds] = value;
  }
  return merged;
}

export interface RiskTask {
  id: string;
  status: TaskStatus;
  /** Calendar date `YYYY-MM-DD`. */
  dueDate: string | null;
  milestoneId: string | null;
  /** When the task last became blocked (RFC 3339), derived from its history; null when unknown. */
  blockedSince: string | null;
}

export interface RiskMilestone {
  id: string;
  /** Calendar date `YYYY-MM-DD`. */
  targetDate: string | null;
  status: "planned" | "active" | "completed" | "cancelled";
}

export interface RiskApproval {
  id: string;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  /** RFC 3339. */
  requestedAt: string;
}

export interface RiskInput {
  /** Calendar date `YYYY-MM-DD` in the organization's time zone (OQ-097). */
  today: string;
  /** The current instant, RFC 3339. */
  now: string;
  tasks: readonly RiskTask[];
  milestones?: readonly RiskMilestone[];
  approvals?: readonly RiskApproval[];
  thresholds?: RiskThresholds;
}

export interface RiskFlag {
  kind: RiskKind;
  entityType: "task" | "milestone" | "approval";
  entityId: string;
  rule: string;
  inputs: Record<string, string | number | string[]>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const isOpen = (status: TaskStatus) => !FINISHED_STATUSES.has(status);

/** Whole days elapsed from `since` to `now`, and whether strictly more than `days` × 24 h passed (OQ-097). */
function elapsed(since: string, now: string, days: number): { days: number; over: boolean } {
  const ms = Date.parse(now) - Date.parse(since);
  return { days: Math.floor(ms / DAY_MS), over: ms > days * DAY_MS };
}

/** Every delivery-risk flag of the input, by kind in `RISK_KINDS` order, then in input order (OQ-014). */
export function detectRisks(input: RiskInput): RiskFlag[] {
  const thresholds = input.thresholds ?? DEFAULT_RISK_THRESHOLDS;
  const flags: RiskFlag[] = [];
  const flag = (
    kind: RiskKind,
    entityType: RiskFlag["entityType"],
    entityId: string,
    inputs: RiskFlag["inputs"],
  ) => flags.push({ kind, entityType, entityId, rule: RISK_RULES[kind], inputs });

  for (const task of input.tasks) {
    if (isOpen(task.status) && task.dueDate !== null && task.dueDate < input.today) {
      flag("task_overdue", "task", task.id, {
        due_date: task.dueDate,
        today: input.today,
        status: task.status,
      });
    }
  }
  for (const task of input.tasks) {
    if (task.status !== "blocked" || task.blockedSince === null) continue;
    const { days, over } = elapsed(task.blockedSince, input.now, thresholds.blocked_days);
    if (over) {
      flag("task_blocked", "task", task.id, {
        blocked_since: task.blockedSince,
        days_blocked: days,
        blocked_days: thresholds.blocked_days,
      });
    }
  }
  for (const milestone of input.milestones ?? []) {
    if (milestone.status === "cancelled" || milestone.targetDate === null) continue;
    if (milestone.targetDate >= input.today) continue;
    const open = input.tasks
      .filter((t) => t.milestoneId === milestone.id && isOpen(t.status))
      .map((t) => t.id);
    if (open.length > 0) {
      flag("milestone_overdue", "milestone", milestone.id, {
        target_date: milestone.targetDate,
        today: input.today,
        open_tasks: open,
      });
    }
  }
  for (const approval of input.approvals ?? []) {
    if (approval.status !== "pending") continue;
    const { days, over } = elapsed(approval.requestedAt, input.now, thresholds.approval_pending_days);
    if (over) {
      flag("approval_pending", "approval", approval.id, {
        requested_at: approval.requestedAt,
        days_pending: days,
        approval_pending_days: thresholds.approval_pending_days,
      });
    }
  }
  return flags;
}

export const PROJECT_HEALTHS = ["on_track", "at_risk", "off_track"] as const;
export type ProjectHealth = (typeof PROJECT_HEALTHS)[number];

/** Kinds that put a project off track; the others only put it at risk (OQ-192). */
const OFF_TRACK_KINDS: ReadonlySet<RiskKind> = new Set(["task_overdue", "milestone_overdue"]);

/**
 * A project's health from its risk flags, no score (OQ-192): `off_track` with any overdue task or milestone,
 * `at_risk` with only blocked tasks or waiting approvals, `on_track` with no flag.
 */
export function projectHealth(flags: readonly Pick<RiskFlag, "kind">[]): ProjectHealth {
  if (flags.some((f) => OFF_TRACK_KINDS.has(f.kind))) return "off_track";
  return flags.length > 0 ? "at_risk" : "on_track";
}
