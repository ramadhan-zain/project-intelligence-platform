// Markdown of each report and generated document (T-087, FR-12.3, FR-11.6; OQ-179, OQ-181), built from the
// structured records alone (FR-12.4): no LLM, no provider, the same records give the same text. Living documents
// carry no date of their own, so a refresh with nothing changed writes no new version.
import type {
  Bounded,
  ReportFacts,
  ReportProject,
  ReportPullRequest,
  ReportQaResult,
  ReportTask,
  ReportTaskChange,
} from "@pip/db";
import { daysBetween, localDate, localDateTime, type ReportPeriod } from "./period.js";

/** The six FR-12.3 reports; one document per report and period. */
export const REPORT_TYPES = [
  "daily_development_summary",
  "milestone_report",
  "requirement_change_report",
  "outstanding_approval_report",
  "qa_status_report",
  "weekly_project_summary",
] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

/** The FR-11.6 documents kept up to date in place; the weekly progress report is `weekly_project_summary`. */
export const GENERATED_KINDS = [
  "project_overview",
  "repository_overview",
  "current_development_state",
  "release_notes",
  "technical_summary",
] as const;
export type GeneratedKind = (typeof GENERATED_KINDS)[number];

export const REPORT_TITLES: Record<ReportType | GeneratedKind, string> = {
  daily_development_summary: "Daily development summary",
  milestone_report: "Milestone report",
  requirement_change_report: "Requirement change report",
  outstanding_approval_report: "Outstanding approval report",
  qa_status_report: "QA status report",
  weekly_project_summary: "Weekly project summary",
  project_overview: "Project overview",
  repository_overview: "Repository overview",
  current_development_state: "Current development state",
  release_notes: "Release notes",
  technical_summary: "Technical summary",
};

/** Document category of each generated document (OQ-181); the reports are `custom`. */
export const GENERATED_TYPES: Record<GeneratedKind, string> = {
  project_overview: "overview",
  repository_overview: "overview",
  current_development_state: "development_notes",
  release_notes: "release_notes",
  technical_summary: "technical_decision",
};

export interface RenderContext {
  project: ReportProject;
  facts: ReportFacts;
  timeZone: string;
}

// ---------------------------------------------------------------------------------------------------------
// Markdown helpers

const MAX_TEXT = 280;

/** One line of text, table-safe, at most `max` characters. */
export function inline(text: string | null | undefined, max = MAX_TEXT): string {
  const one = (text ?? "").replace(/\s+/g, " ").trim().replace(/\|/g, "\\|");
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

const firstLine = (text: string) => inline(text.split("\n", 1)[0]);
const label = (value: string) => value.replace(/_/g, " ");

function table(head: string[], rows: string[][]): string[] {
  return [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${r.join(" | ")} |`),
  ];
}

/** A list, "None." when empty, and how many more there were past the limit. */
function list<T>(b: Bounded<T>, line: (item: T) => string): string[] {
  if (b.total === 0) return ["None."];
  const out = b.items.map((i) => `- ${line(i)}`);
  if (b.total > b.items.length) out.push(`- … and ${b.total - b.items.length} more`);
  return out;
}

function boundedTable<T>(b: Bounded<T>, head: string[], row: (item: T) => string[]): string[] {
  if (b.total === 0) return ["None."];
  const out = table(head, b.items.map(row));
  if (b.total > b.items.length) out.push("", `… and ${b.total - b.items.length} more.`);
  return out;
}

function counts(values: Record<string, number>, order: readonly string[]): string {
  const keys = [
    ...order.filter((k) => k in values),
    ...Object.keys(values)
      .filter((k) => !order.includes(k))
      .sort(),
  ];
  if (keys.length === 0) return "None.";
  return keys.map((k) => `${label(k)}: ${values[k]}`).join(" · ");
}

const TASK_ORDER = ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"];
const REQUIREMENT_ORDER = ["draft", "in_review", "approved", "implemented", "verified", "obsolete"];
const QA_ORDER = ["passed", "failed", "blocked", "skipped", "in_progress", "planned"];

const taskRef = (t: { externalId: string | null; title: string }) =>
  t.externalId ? `${inline(t.externalId, 40)} ${inline(t.title)}` : inline(t.title);
const taskLine = (t: ReportTask) =>
  `${taskRef(t)}${t.priority ? ` (${t.priority})` : ""}${t.dueDate ? `, due ${t.dueDate}` : ""}`;
const changeLine = (tz: string) => (c: ReportTaskChange) =>
  `${taskRef(c)} → ${label(c.status)} (${localDateTime(c.at, tz)})`;
const prLine = (p: ReportPullRequest) => `#${p.number} ${inline(p.title)} (${p.status})`;
const qaLine = (tz: string) => (q: ReportQaResult) => {
  const subject = [q.requirementCode, q.taskTitle ? inline(q.taskTitle) : null].filter(Boolean).join(", ");
  const outcome = q.result ?? label(q.testStatus);
  return `${inline(q.title)}: ${outcome}${subject ? ` (${subject})` : ""}${q.testedAt ? `, ${localDateTime(q.testedAt, tz)}` : ""}${q.bugTaskTitle ? `; bug: ${inline(q.bugTaskTitle)}` : ""}`;
};

function header(title: string, ctx: RenderContext, period?: ReportPeriod): string[] {
  const out = [`# ${title}: ${inline(ctx.project.name)}`, ""];
  if (period) {
    const span = period.start === period.end ? period.start : `${period.start} to ${period.end}`;
    out.push(`Period: ${span} (${ctx.timeZone}). Built from the platform's records.`, "");
  } else {
    out.push("Built from the platform's records; updated daily.", "");
  }
  return out;
}

function activity(ctx: RenderContext): string[] {
  const f = ctx.facts;
  const tz = ctx.timeZone;
  return [
    "## Tasks",
    "",
    `Created: ${f.tasksCreated} · Status changes: ${f.statusChanges.total} · Completed: ${f.completedTasks.total}`,
    "",
    "### Completed",
    "",
    ...list(f.completedTasks, changeLine(tz)),
    "",
    "### Status changes",
    "",
    ...list(f.statusChanges, changeLine(tz)),
    "",
    "### Blocked now",
    "",
    ...list(f.blockedTasks, taskLine),
    "",
    "## Code",
    "",
    `Commits: ${f.commits.total} · Pull requests opened: ${f.openedPullRequests.total} · merged: ${f.mergedPullRequests.total} · open now: ${f.openPullRequests}`,
    "",
    "### Commits",
    "",
    ...list(
      f.commits,
      (c) => `\`${c.sha.slice(0, 7)}\` ${firstLine(c.message)} (${inline(c.authorName, 80)})`,
    ),
    "",
    "### Merged pull requests",
    "",
    ...list(f.mergedPullRequests, prLine),
  ];
}

function milestoneTable(ctx: RenderContext): string[] {
  const { milestones, asOf } = ctx.facts;
  if (milestones.length === 0) return ["No milestones."];
  return table(
    ["Milestone", "Status", "Target", "Done", "Progress"],
    milestones.map((m) => {
      const late =
        m.targetDate && m.targetDate < asOf && m.status !== "completed" && m.status !== "cancelled"
          ? " (late)"
          : "";
      const pct = m.tasks === 0 ? "-" : `${Math.round((100 * m.done) / m.tasks)} %`;
      return [
        inline(m.name),
        label(m.status),
        `${m.targetDate ?? "-"}${late}`,
        `${m.done} / ${m.tasks}`,
        pct,
      ];
    }),
  );
}

// ---------------------------------------------------------------------------------------------------------
// The reports (FR-12.3)

export function renderReport(type: ReportType, ctx: RenderContext, period: ReportPeriod): string {
  const f = ctx.facts;
  const tz = ctx.timeZone;
  const out = header(REPORT_TITLES[type], ctx, period);
  switch (type) {
    case "daily_development_summary":
      out.push(...activity(ctx));
      break;
    case "weekly_project_summary": {
      const published = f.releases.items.filter(
        (r) => r.publishedAt && r.publishedAt >= f.window.from && r.publishedAt < f.window.to,
      );
      out.push(
        ...activity(ctx),
        "",
        "## Milestones",
        "",
        ...milestoneTable(ctx),
        "",
        "## Requirements",
        "",
        `New versions: ${f.requirementVersions.total} · Change requests changed: ${f.changeRequests.total} · Approvals pending: ${f.pendingApprovals.total}`,
        "",
        "## QA",
        "",
        `Tested: ${f.qaTested.total} · Open failures: ${f.qaOpenFailures.total}`,
        "",
        "## Releases",
        "",
        ...(published.length === 0
          ? ["None."]
          : published.map(
              (r) =>
                `- ${inline(r.tag, 80)}${r.name ? ` ${inline(r.name)}` : ""} (${localDate(r.publishedAt as Date, tz)})`,
            )),
      );
      break;
    }
    case "milestone_report": {
      const open = Object.entries(f.taskStatusCounts)
        .filter(([s]) => s !== "done" && s !== "cancelled")
        .reduce((n, [, c]) => n + c, 0);
      out.push(
        `As of ${f.asOf}. Open tasks: ${open} · Overdue: ${f.overdueTasks.total}`,
        "",
        ...milestoneTable(ctx),
        "",
        "## Overdue tasks",
        "",
        ...list(f.overdueTasks, taskLine),
      );
      break;
    }
    case "requirement_change_report":
      out.push(
        `Requirements by status: ${counts(f.requirementStatusCounts, REQUIREMENT_ORDER)}`,
        "",
        "## New requirement versions",
        "",
        ...boundedTable(
          f.requirementVersions,
          ["Requirement", "Version", "Status", "Approval", "From change request"],
          (v) => [
            `${inline(v.code, 40)} ${inline(v.title)}`,
            String(v.version),
            label(v.status),
            label(v.approvalStatus),
            v.changeRequestCode ? inline(v.changeRequestCode, 40) : "-",
          ],
        ),
        "",
        "## Change requests",
        "",
        ...boundedTable(f.changeRequests, ["Change request", "Status", "Requirement"], (c) => [
          `${inline(c.code, 40)} ${inline(c.title)}`,
          label(c.status),
          c.requirementCode ? inline(c.requirementCode, 40) : "-",
        ]),
      );
      break;
    case "outstanding_approval_report":
      out.push(
        `As of ${f.asOf}. Pending: ${f.pendingApprovals.total}`,
        "",
        ...boundedTable(
          f.pendingApprovals,
          ["Subject", "Kind", "Asked of", "Version", "Since", "Days waiting"],
          (a) => {
            const since = localDate(a.createdAt, tz);
            return [
              inline(a.subject),
              label(a.entityType),
              a.approvalType,
              a.entityVersion === null ? "-" : String(a.entityVersion),
              since,
              String(Math.max(0, daysBetween(since, f.asOf))),
            ];
          },
        ),
      );
      break;
    case "qa_status_report":
      out.push(
        `All results: ${counts(f.qaResultCounts, QA_ORDER)}`,
        "",
        "## Tested in the period",
        "",
        ...list(f.qaTested, qaLine(tz)),
        "",
        "## Open failures",
        "",
        ...list(f.qaOpenFailures, qaLine(tz)),
      );
      break;
  }
  return `${out.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------------------
// The generated documents (FR-11.6)

export function renderGenerated(kind: GeneratedKind, ctx: RenderContext): string {
  const f = ctx.facts;
  const p = ctx.project;
  const tz = ctx.timeZone;
  const out = header(REPORT_TITLES[kind], ctx);
  const taskTotal = Object.values(f.taskStatusCounts).reduce((n, c) => n + c, 0);
  switch (kind) {
    case "project_overview":
      out.push(
        ...(p.description ? [inline(p.description, 2000), ""] : []),
        `- Status: ${label(p.status)}`,
        `- Start: ${p.startDate ?? "-"} · Target: ${p.targetDate ?? "-"}`,
        `- Repositories: ${f.repositories.length}`,
        `- Tasks: ${taskTotal} (${counts(f.taskStatusCounts, TASK_ORDER)})`,
        `- Milestones: ${f.milestones.length}`,
        `- Requirements: ${counts(f.requirementStatusCounts, REQUIREMENT_ORDER)}`,
        `- Technical decisions: ${f.decisions.total}`,
        `- Releases: ${f.releases.total}`,
      );
      break;
    case "repository_overview":
      out.push(
        ...(f.repositories.length === 0
          ? ["No repositories."]
          : table(
              [
                "Repository",
                "Provider",
                "Default branch",
                "Integration",
                "Commits",
                "Open pull requests",
                "Latest commit",
              ],
              f.repositories.map((r) => [
                inline(r.url, 200),
                r.provider,
                inline(r.defaultBranch, 80),
                label(r.integrationStatus),
                String(r.commits),
                String(r.openPullRequests),
                r.latestCommitAt ? localDate(r.latestCommitAt, tz) : "-",
              ]),
            )),
      );
      break;
    case "current_development_state":
      out.push(
        `Tasks: ${counts(f.taskStatusCounts, TASK_ORDER)}`,
        "",
        `Open pull requests: ${f.openPullRequests} · Approvals pending: ${f.pendingApprovals.total} · Open QA failures: ${f.qaOpenFailures.total}`,
        "",
        "## Blocked tasks",
        "",
        ...list(f.blockedTasks, taskLine),
        "",
        "## Overdue tasks",
        "",
        ...list(f.overdueTasks, taskLine),
        "",
        "## Milestones",
        "",
        ...milestoneTable(ctx),
      );
      break;
    case "release_notes":
      if (f.releases.total === 0) out.push("No releases.");
      for (const r of f.releases.items) {
        const when = r.publishedAt ? ` (${localDate(r.publishedAt, tz)})` : "";
        out.push(
          `## ${inline(r.tag, 80)}${r.name && r.name !== r.tag ? ` ${inline(r.name)}` : ""}${when}`,
          "",
          ...list(r.commits, (c) =>
            `\`${c.sha.slice(0, 7)}\` ${c.message ? firstLine(c.message) : ""}`.trimEnd(),
          ),
          "",
        );
      }
      if (f.releases.total > f.releases.items.length) {
        out.push(`… and ${f.releases.total - f.releases.items.length} earlier releases.`);
      }
      break;
    case "technical_summary":
      out.push(`Current technical decisions: ${f.decisions.total}`, "");
      for (const d of f.decisions.items) {
        out.push(
          `## ${inline(d.title)}`,
          "",
          inline(d.decision, 1000),
          "",
          `Source: ${d.sourcePath ? inline(d.sourcePath, 200) : d.origin}`,
          "",
        );
      }
      if (f.decisions.total > f.decisions.items.length) {
        out.push(`… and ${f.decisions.total - f.decisions.items.length} more.`);
      }
      break;
  }
  return `${out.join("\n").trimEnd()}\n`;
}
