// Reports across projects (T-094, FR-12.5, AC-25; S-15, R-28). The FR-12.3 reports (T-087) of the projects the
// caller sees, as the management view sees them (OQ-194, OQ-190), each only if the caller may read it as a
// document; the FR-11.6 living documents are not listed (OQ-195). Nothing is generated for the list (OQ-197).
import { z } from "zod";
import { ListQuery, listOf, repeated } from "./list.js";
import { defineRoute } from "./route.js";

/** The six FR-12.3 reports, in the order the list shows them within one period (OQ-196). */
export const REPORT_TYPES = [
  "daily_development_summary",
  "milestone_report",
  "requirement_change_report",
  "outstanding_approval_report",
  "qa_status_report",
  "weekly_project_summary",
] as const;
export const ReportType = z.enum(REPORT_TYPES);
export type ReportType = z.infer<typeof ReportType>;

/** Projects the list reads at most, as the management view (`truncated` when more). */
export const REPORT_PROJECT_CAP = 200;

const OrgParams = z.object({ orgId: z.uuid() });
const CalendarDate = z.iso.date();
const ProjectRef = z.object({ id: z.uuid(), name: z.string() });

export const ListReportsQuery = ListQuery.extend({
  project: repeated(z.uuid()).optional(),
  type: repeated(ReportType).optional(),
  /** Reports whose period ends on or after this date. */
  from: CalendarDate.optional(),
  /** Reports whose period starts on or before this date. */
  to: CalendarDate.optional(),
});
export type ListReportsQuery = z.infer<typeof ListReportsQuery>;

export const Report = z.object({
  /** The report's document (S-10). */
  id: z.uuid(),
  title: z.string(),
  report_type: ReportType,
  period_start: CalendarDate,
  period_end: CalendarDate,
  /** The IANA time zone the period was taken in (OQ-180). */
  time_zone: z.string(),
  project: ProjectRef,
  updated_at: z.iso.datetime({ offset: true }),
});
export type Report = z.infer<typeof Report>;

export const ReportList = listOf(Report).extend({
  total: z.number().int().nonnegative(),
  /** The projects the caller sees, by name: the project filter's choices. */
  projects: z.array(ProjectRef),
  /** More than `REPORT_PROJECT_CAP` projects matched; only the first, by name, are read. */
  truncated: z.boolean(),
});
export type ReportList = z.infer<typeof ReportList>;

export const listReportsRoute = defineRoute({
  method: "GET",
  path: "/api/organizations/:orgId/reports",
  operationId: "listReports",
  summary: "The FR-12.3 reports of every project the caller sees, newest period first (R-28, FR-12.5)",
  tag: "reports",
  auth: "member",
  params: OrgParams,
  query: ListReportsQuery,
  responses: { 200: ReportList },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const REPORT_ROUTES = [listReportsRoute] as const;
