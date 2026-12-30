// Reports job (T-087, FR-12.3, FR-12.4, FR-11.6; OQ-029, OQ-179 – OQ-182). Every 15 minutes, for each organization
// in its own system tenant context, each project that is not archived gets the reports that are due in the
// organization's time zone: the five daily ones once local time reaches 08:00, the weekly project summary on Monday
// from 08:00, each covering the period that just ended. With the daily ones the generated documents (project and
// repository overview, current development state, release notes, technical summary) are refreshed in place. Every
// report is a `generated` document named by its period, so a pass repeated in the period writes nothing, and a pass
// after downtime makes the latest one. Built from structured records only: no LLM call (FR-12.4, NFR-3); the
// dependency rule `no-llm-in-reports` keeps LLM code out of this folder. One project failing is logged and the pass
// goes on; the pass then throws so the job is retried.
import {
  type Database,
  generatedDocumentKeys,
  maintenanceOrganizationIds,
  organizationTimeZone,
  projectReportFacts,
  type ReportProject,
  reportProjects,
  type TenantTransaction,
  withTenant,
  writeGeneratedDocument,
} from "@pip/db";
import type { Log } from "../../runtime/index.js";
import { duePeriods, type ReportPeriod, reportTimeZone } from "./period.js";
import {
  GENERATED_KINDS,
  GENERATED_TYPES,
  type GeneratedKind,
  REPORT_TITLES,
  REPORT_TYPES,
  type RenderContext,
  type ReportType,
  renderGenerated,
  renderReport,
} from "./render.js";

export * from "./period.js";
export { GENERATED_KINDS, REPORT_TYPES } from "./render.js";

/** Every 15 minutes, UTC: a report is made at the first pass from 08:00 in each organization's time zone (OQ-180). */
export const REPORTS_SCHEDULE = { pattern: "*/15 * * * *", tz: "UTC" } as const;
export const REPORTS_JOB = "reports";
/** Name of what makes these documents (`documents.generator`), with the version of the report format. */
export const REPORT_GENERATOR_NAME = "pip-reports";
export const REPORT_GENERATOR = `${REPORT_GENERATOR_NAME}/1`;

const WEEKLY: ReportType = "weekly_project_summary";
const DAILY = REPORT_TYPES.filter((t) => t !== WEEKLY);

export interface ReportsReport {
  organizations: number;
  projects: number;
  created: number;
  updated: number;
  unchanged: number;
  /** Projects that failed, and organizations whose projects could not be listed. */
  failed: string[];
}

export interface ReportsOptions {
  now?: Date;
  log?: Log;
  organizationIds?: string[];
}

const jsonLog: Log = (entry) => console.log(JSON.stringify(entry));

/** `report:<type>:<first date of the period>` (OQ-181). */
export const reportKey = (type: ReportType, period: ReportPeriod) => `report:${type}:${period.start}`;
/** `generated:<kind>` (OQ-181). */
export const generatedKey = (kind: GeneratedKind) => `generated:${kind}`;

async function reportProject(
  tx: TenantTransaction,
  orgId: string,
  project: ReportProject,
  now: Date,
  timeZone: string,
  report: ReportsReport,
): Promise<number> {
  const due = duePeriods(now, timeZone);
  const known = await generatedDocumentKeys(tx, project.id, REPORT_GENERATOR_NAME);
  const daily = DAILY.filter((t) => !known.has(reportKey(t, due.daily)));
  const weekly = !known.has(reportKey(WEEKLY, due.weekly));
  // The generated documents are refreshed with the daily summary, once a day.
  const refresh = !known.has(reportKey("daily_development_summary", due.daily));
  if (daily.length === 0 && !weekly && !refresh) return 0;

  let written = 0;
  const write = async (doc: {
    externalId: string;
    title: string;
    type: string;
    content: string;
    metadata: Record<string, unknown>;
  }) => {
    const result = await writeGeneratedDocument(tx, {
      organizationId: orgId,
      projectId: project.id,
      generator: REPORT_GENERATOR,
      ...doc,
    });
    report[result] += 1;
    if (result !== "unchanged") written += 1;
  };
  const periodMeta = (type: string, p: ReportPeriod) => ({
    report_type: type,
    period_start: p.start,
    period_end: p.end,
    time_zone: due.timeZone,
    from: p.from.toISOString(),
    to: p.to.toISOString(),
  });

  if (daily.length > 0 || refresh) {
    const ctx: RenderContext = {
      project,
      timeZone: due.timeZone,
      facts: await projectReportFacts(tx, project.id, due.daily, due.asOf),
    };
    for (const type of daily) {
      await write({
        externalId: reportKey(type, due.daily),
        title: `${REPORT_TITLES[type]} ${due.daily.start}`,
        type: "custom",
        content: renderReport(type, ctx, due.daily),
        metadata: periodMeta(type, due.daily),
      });
    }
    if (refresh) {
      for (const kind of GENERATED_KINDS) {
        await write({
          externalId: generatedKey(kind),
          title: REPORT_TITLES[kind],
          type: GENERATED_TYPES[kind],
          content: renderGenerated(kind, ctx),
          metadata: { generated_kind: kind },
        });
      }
    }
  }
  if (weekly) {
    const ctx: RenderContext = {
      project,
      timeZone: due.timeZone,
      facts: await projectReportFacts(tx, project.id, due.weekly, due.asOf),
    };
    await write({
      externalId: reportKey(WEEKLY, due.weekly),
      title: `${REPORT_TITLES[WEEKLY]} week of ${due.weekly.start}`,
      type: "custom",
      content: renderReport(WEEKLY, ctx, due.weekly),
      metadata: periodMeta(WEEKLY, due.weekly),
    });
  }
  return written;
}

/** One pass over every organization (or `organizationIds`) at `now`. Throws when a project failed, to be retried. */
export async function runReports(db: Database, options: ReportsOptions = {}): Promise<ReportsReport> {
  const { now = new Date(), log = jsonLog } = options;
  const report: ReportsReport = {
    organizations: 0,
    projects: 0,
    created: 0,
    updated: 0,
    unchanged: 0,
    failed: [],
  };
  for (const orgId of options.organizationIds ?? (await maintenanceOrganizationIds(db))) {
    report.organizations += 1;
    const tenant = { orgId, userId: null };
    let timeZone: string;
    let projects: ReportProject[];
    try {
      [timeZone, projects] = await withTenant(db, tenant, async (tx) => [
        reportTimeZone(await organizationTimeZone(tx, orgId)),
        await reportProjects(tx),
      ]);
    } catch (err) {
      report.failed.push(orgId);
      log({ msg: "reports failed", organization_id: orgId, error: (err as Error).message });
      continue;
    }
    for (const project of projects) {
      report.projects += 1;
      try {
        const written = await withTenant(db, tenant, (tx) =>
          reportProject(tx, orgId, project, now, timeZone, report),
        );
        if (written > 0)
          log({ msg: "reports written", organization_id: orgId, project_id: project.id, count: written });
      } catch (err) {
        report.failed.push(project.id);
        log({
          msg: "reports failed",
          organization_id: orgId,
          project_id: project.id,
          error: (err as Error).message,
        });
      }
    }
  }
  if (report.failed.length > 0) throw new Error(`reports failed for ${report.failed.length} project(s)`);
  return report;
}
