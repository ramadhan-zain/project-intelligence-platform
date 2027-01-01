// Management view (T-088, FR-6.6, AC-25; S-14, R-27). Owners and admins see every project of the organization;
// other members the projects they are a member of (OQ-190); archived projects are left out. Health is a label
// from the delivery-risk flags, no score (OQ-192); scope changes and reports follow OQ-193; resource allocation
// is the open-task count per assignee per project, nothing more (D-011).
import { z } from "zod";
import { ProjectStatus } from "../enums.js";
import { sortBy } from "./list.js";
import { RISK_FLAG_KINDS } from "./planning.js";
import { defineRoute } from "./route.js";

const OrgParams = z.object({ orgId: z.uuid() });
const CalendarDate = z.iso.date();
const Iso = z.iso.datetime({ offset: true });
const Count = z.number().int().nonnegative();
const Person = z.object({ id: z.uuid(), name: z.string() });

export const PROJECT_HEALTHS = ["on_track", "at_risk", "off_track"] as const;
export const ProjectHealth = z.enum(PROJECT_HEALTHS);
export type ProjectHealth = z.infer<typeof ProjectHealth>;

/** `health` sorts worst first (off track, at risk, on track); `-health` best first. */
export const MANAGEMENT_SORT_FIELDS = ["health", "name", "target_date"] as const;

export const ManagementQuery = z.object({
  health: ProjectHealth.optional(),
  /** `true`: only projects the caller is a project member of. */
  mine: z.enum(["true", "false"]).optional(),
  sort: sortBy(MANAGEMENT_SORT_FIELDS).default("health"),
});
export type ManagementQuery = z.infer<typeof ManagementQuery>;

const ReportLink = z.object({ id: z.uuid(), title: z.string(), date: CalendarDate });

export const ManagementProject = z.object({
  id: z.uuid(),
  name: z.string(),
  status: ProjectStatus,
  project_manager: Person.nullable(),
  target_date: CalendarDate.nullable(),
  /** As the project list has it (OQ-006); null when no task is left to count. */
  progress: z.object({ value: z.number().min(0).max(1), rule_name: z.string() }).nullable(),
  health: ProjectHealth,
  /** Flags per rule, every rule present (OQ-014). */
  risk_counts: z.object(
    Object.fromEntries(RISK_FLAG_KINDS.map((k) => [k, Count])) as Record<
      (typeof RISK_FLAG_KINDS)[number],
      typeof Count
    >,
  ),
  thresholds: z.object({
    blocked_days: z.number().int().positive(),
    approval_pending_days: z.number().int().positive(),
  }),
  /** Milestones past their target date with unfinished tasks. */
  late_milestones: Count,
  /** Pending approvals asked of clients; when the oldest was asked. */
  client_approvals: z.object({ pending: Count, oldest_requested_at: Iso.nullable() }),
  /** Submitted and undecided; decided in the last 30 days (OQ-193). */
  change_requests: z.object({ waiting: Count, decided_recently: Count }),
  /** The latest daily development summary and weekly project summary (T-087, OQ-179). */
  reports: z.object({ daily: ReportLink.nullable(), weekly: ReportLink.nullable() }),
});
export type ManagementProject = z.infer<typeof ManagementProject>;

export const ManagementOverview = z.object({
  /** The calendar date the risk rules used, in the organization's time zone (OQ-097). */
  today: CalendarDate,
  time_zone: z.string(),
  /** At most `MANAGEMENT_PROJECT_CAP`; `truncated` when more matched. */
  projects: z.array(ManagementProject),
  truncated: z.boolean(),
  /** Oldest target date first, at most 50. */
  late_milestones: z.array(
    z.object({
      project: z.object({ id: z.uuid(), name: z.string() }),
      id: z.uuid(),
      name: z.string(),
      target_date: CalendarDate,
      open_tasks: Count,
    }),
  ),
  /** Open tasks per assignee per project (D-011), people by name; projects without an open task of theirs absent. */
  allocation: z.array(
    z.object({
      assignee: Person,
      counts: z.array(z.object({ project_id: z.uuid(), open: Count })),
      total: Count,
    }),
  ),
});
export type ManagementOverview = z.infer<typeof ManagementOverview>;

export const MANAGEMENT_PROJECT_CAP = 200;
export const MANAGEMENT_LATE_MILESTONE_CAP = 50;

export const getManagementRoute = defineRoute({
  method: "GET",
  path: "/api/organizations/:orgId/management",
  operationId: "getManagement",
  summary:
    "Projects side by side: health from risk flags, late milestones, client approvals, scope changes, reports, open tasks per assignee (R-27, FR-6.6)",
  tag: "management",
  auth: "member",
  params: OrgParams,
  query: ManagementQuery,
  responses: { 200: ManagementOverview },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const MANAGEMENT_ROUTES = [getManagementRoute] as const;
