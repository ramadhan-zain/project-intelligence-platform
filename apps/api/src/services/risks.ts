// Delivery risks of a project (T-088, FR-6.2, OQ-014, OQ-097, OQ-098, OQ-191): the rows `listRiskInputs` reads,
// judged by `detectRisks` of @pip/domain on the organization's calendar date, with each flag's item and inputs.
import type { ProjectRisks, RiskFlag as RiskFlagBody } from "@pip/contracts";
import type { RiskApprovalRow, RiskMilestoneRow, RiskTaskRow } from "@pip/db";
import {
  DEFAULT_RISK_THRESHOLDS,
  detectRisks,
  RISK_KINDS,
  RISK_RULES,
  RiskConfigError,
  type RiskMilestone,
  type RiskThresholds,
  riskThresholds,
  type TaskStatus,
} from "@pip/domain";

export const DEFAULT_TIME_ZONE = "UTC";

/** `tz` when the runtime knows it (IANA name), else UTC: the organization setting is checked when set (OQ-183). */
export function riskTimeZone(tz: string | null | undefined): string {
  if (!tz) return DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

/** The calendar date `YYYY-MM-DD` of `instant` in `tz`. */
export function localDate(instant: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** `settings.risk_thresholds` over the defaults; a stored value the rules refuse falls back to the defaults. */
export function projectRiskThresholds(settings: Record<string, unknown>): RiskThresholds {
  try {
    return riskThresholds(settings.risk_thresholds);
  } catch (err) {
    if (err instanceof RiskConfigError) return { ...DEFAULT_RISK_THRESHOLDS };
    throw err;
  }
}

export interface RiskRows {
  tasks: readonly RiskTaskRow[];
  milestones: readonly RiskMilestoneRow[];
  approvals: readonly RiskApprovalRow[];
}

/** The body of `GET /api/projects/:projectId/risks`. */
export function projectRisks(
  rows: RiskRows,
  options: { now: Date; timeZone: string; thresholds: RiskThresholds },
): ProjectRisks {
  const today = localDate(options.now, options.timeZone);
  const flags = detectRisks({
    today,
    now: options.now.toISOString(),
    tasks: rows.tasks.map((t) => ({
      id: t.id,
      status: t.status as TaskStatus,
      dueDate: t.dueDate,
      milestoneId: t.milestoneId,
      blockedSince: t.blockedSince?.toISOString() ?? null,
    })),
    milestones: rows.milestones.map((m) => ({
      id: m.id,
      targetDate: m.targetDate,
      status: m.status as RiskMilestone["status"],
    })),
    approvals: rows.approvals.map((a) => ({
      id: a.id,
      status: "pending",
      requestedAt: a.requestedAt.toISOString(),
    })),
    thresholds: options.thresholds,
  });

  const titles = new Map<string, string>();
  for (const t of rows.tasks) titles.set(t.id, t.title);
  for (const m of rows.milestones) titles.set(m.id, m.name);
  for (const a of rows.approvals) titles.set(a.id, a.title);
  const ref = (id: string) => ({ id, title: titles.get(id) ?? "" });

  const body: RiskFlagBody[] = flags.map((f) => {
    const open = f.inputs.open_tasks;
    return {
      kind: f.kind,
      rule: f.rule,
      entity: { type: f.entityType, ...ref(f.entityId) },
      inputs: f.inputs,
      related: Array.isArray(open) ? open.map(ref) : [],
    };
  });
  return {
    today,
    time_zone: options.timeZone,
    thresholds: { ...options.thresholds },
    rules: RISK_KINDS.map((kind) => ({
      kind,
      rule: RISK_RULES[kind],
      count: flags.filter((f) => f.kind === kind).length,
    })),
    flags: body,
  };
}
