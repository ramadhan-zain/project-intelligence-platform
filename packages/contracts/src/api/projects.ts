// Projects and project members (T-032, FR-1.3, FR-1.4, FR-1.5, R-05–R-07, OQ-070–OQ-074). Every route asks the
// permission evaluator (T-017): a project the caller may not read answers 404, an action they may not take 403.
import { z } from "zod";
import { ProjectRole, ProjectStatus, ProjectVisibility } from "../enums.js";
import { SessionUser } from "./auth.js";
import { ListQuery, listOf, repeated, sortBy } from "./list.js";
import { defineRoute } from "./route.js";

const ProjectParams = z.object({ projectId: z.uuid() });
const ProjectMemberParams = ProjectParams.extend({ memberId: z.uuid() });

/** A calendar date, `YYYY-MM-DD`. */
const CalendarDate = z.iso.date();

const ProjectName = z.string().trim().min(1).max(100);
const ProjectDescription = z.string().trim().max(2000);

/** The roles these routes give; `client` comes only from a project share (OQ-072). */
export const AssignableProjectRole = ProjectRole.exclude(["client"]);
export type AssignableProjectRole = z.infer<typeof AssignableProjectRole>;

const datesInOrder = (b: { start_date?: string | null; target_date?: string | null }) =>
  !b.start_date || !b.target_date || b.target_date >= b.start_date;
const DATES_IN_ORDER = { message: "target_date is before start_date", path: ["target_date"] };

/** Progress rules (T-018, OQ-006); the same values as `PROGRESS_RULES` in @pip/domain. */
export const PROGRESS_RULE_IDS = ["task_count", "priority_weighted"] as const;
const Weight = z.number().positive().max(1000);

/** A project's progress rule (OQ-108); `weights` applies to `priority_weighted` only. */
export const ProgressRuleSetting = z.object({
  rule: z.enum(PROGRESS_RULE_IDS),
  weights: z
    .object({ low: Weight, medium: Weight, high: Weight, urgent: Weight, none: Weight })
    .partial()
    .optional(),
});
export type ProgressRuleSetting = z.infer<typeof ProgressRuleSetting>;

/** Delivery-risk thresholds in days (OQ-098); the same values as `DEFAULT_RISK_THRESHOLDS` in @pip/domain. */
export const RISK_THRESHOLD_DEFAULTS = { blocked_days: 3, approval_pending_days: 5 } as const;
export type RiskThresholdKey = keyof typeof RISK_THRESHOLD_DEFAULTS;
const ThresholdDays = z.number().int().min(1).max(365);

/** The thresholds a project overrides; an absent one is its default (OQ-098, OQ-191). */
export const RiskThresholdsSetting = z.object({
  blocked_days: ThresholdDays.optional(),
  approval_pending_days: ThresholdDays.optional(),
});
export type RiskThresholdsSetting = z.infer<typeof RiskThresholdsSetting>;

/** Per-project options. Absent `progress_rule` = `task_count`; absent `risk_thresholds` = the defaults. */
export const ProjectSettings = z.object({
  progress_rule: ProgressRuleSetting.optional(),
  risk_thresholds: RiskThresholdsSetting.optional(),
});
export type ProjectSettings = z.infer<typeof ProjectSettings>;

export const Project = z.object({
  id: z.uuid(),
  organization_id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  status: ProjectStatus,
  visibility: ProjectVisibility,
  /** An active member of the organization; a label, not a grant: rights come from project roles (OQ-071). */
  project_manager: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  start_date: CalendarDate.nullable(),
  target_date: CalendarDate.nullable(),
  /** The caller's project role; null for an owner or admin without one, or a reader by visibility. */
  my_role: ProjectRole.nullable(),
  repository_count: z.number().int().nonnegative(),
  /** `open`: any status but done and cancelled; `blocked`: status blocked (OQ-074). */
  task_counts: z.object({ open: z.number().int().nonnegative(), blocked: z.number().int().nonnegative() }),
  /** Under the project's rule (OQ-006, OQ-108); null when no task is left to count. */
  progress: z.object({ value: z.number().min(0).max(1), rule_name: z.string() }).nullable(),
  /** The latest event of the project, else its last change (OQ-074). */
  last_activity_at: z.iso.datetime({ offset: true }),
  created_at: z.iso.datetime({ offset: true }),
  version: z.number().int().positive(),
});
export type Project = z.infer<typeof Project>;

/** One project with the caller's permissions on it, which drive the actions a screen shows (R-06). */
export const ProjectDetail = Project.extend({ permissions: z.array(z.string()), settings: ProjectSettings });
export type ProjectDetail = z.infer<typeof ProjectDetail>;

export const PROJECT_SORT_FIELDS = ["last_activity_at", "name", "target_date"] as const;

export const ListProjectsQuery = ListQuery.extend({
  organization_id: z.uuid(),
  /** Matches the name, case-insensitive. */
  q: z.string().trim().min(1).max(100).optional(),
  /** Absent: every status but `archived`. */
  status: repeated(ProjectStatus).optional(),
  /** `true`: only projects the caller is a project member of. */
  mine: z.enum(["true", "false"]).optional(),
  sort: sortBy(PROJECT_SORT_FIELDS).default("-last_activity_at"),
});
export type ListProjectsQuery = z.infer<typeof ListProjectsQuery>;

/** FR-1.3 fields of a new project (owner, admin; OQ-071). */
export const CreateProjectBody = z
  .object({
    organization_id: z.uuid(),
    name: ProjectName,
    description: ProjectDescription.nullable().optional(),
    status: ProjectStatus.default("planned"),
    visibility: ProjectVisibility.default("organization"),
    /** A user id: an active member of the organization (OQ-071). */
    project_manager_id: z.uuid().nullable().optional(),
    start_date: CalendarDate.nullable().optional(),
    target_date: CalendarDate.nullable().optional(),
  })
  .refine(datesInOrder, DATES_IN_ORDER);
export type CreateProjectBody = z.infer<typeof CreateProjectBody>;

/** Send with `If-Match: <version>`. `null` clears an optional field. */
export const UpdateProjectBody = z
  .object({
    name: ProjectName.optional(),
    description: ProjectDescription.nullable().optional(),
    status: ProjectStatus.optional(),
    visibility: ProjectVisibility.optional(),
    project_manager_id: z.uuid().nullable().optional(),
    start_date: CalendarDate.nullable().optional(),
    target_date: CalendarDate.nullable().optional(),
    /**
     * Replaces the given settings; `progress_rule: null` returns to the default rule (OQ-108). `risk_thresholds`
     * changes the thresholds it names, `null` for one returns it to its default, `null` for all returns all (OQ-191).
     */
    settings: z
      .object({
        progress_rule: ProgressRuleSetting.nullable().optional(),
        risk_thresholds: z
          .strictObject({
            blocked_days: ThresholdDays.nullable().optional(),
            approval_pending_days: ThresholdDays.nullable().optional(),
          })
          .nullable()
          .optional(),
      })
      .optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Give at least one field" })
  .refine(datesInOrder, DATES_IN_ORDER);
export type UpdateProjectBody = z.infer<typeof UpdateProjectBody>;

export const ProjectMember = z.object({
  /** The project membership id, not the user id. */
  id: z.uuid(),
  user: SessionUser,
  role: ProjectRole,
  /** Stored and shown; no rule reads it and these routes do not change it (OQ-054, OQ-073). */
  permissions: z.array(z.string()),
  added_at: z.iso.datetime({ offset: true }),
});
export type ProjectMember = z.infer<typeof ProjectMember>;

export const ListProjectMembersQuery = ListQuery.extend({
  /** Matches name or e-mail, case-insensitive. */
  q: z.string().trim().min(1).max(100).optional(),
  role: repeated(ProjectRole).optional(),
});
export type ListProjectMembersQuery = z.infer<typeof ListProjectMembersQuery>;

/** Adds an active member of the project's organization (OQ-072). */
export const AddProjectMemberBody = z.object({ user_id: z.uuid(), role: AssignableProjectRole });
export type AddProjectMemberBody = z.infer<typeof AddProjectMemberBody>;

export const UpdateProjectMemberBody = z.object({ role: AssignableProjectRole });
export type UpdateProjectMemberBody = z.infer<typeof UpdateProjectMemberBody>;

export const listProjectsRoute = defineRoute({
  method: "GET",
  path: "/api/projects",
  operationId: "listProjects",
  summary: "Projects of an organization the caller may read, with the total matching the filter",
  tag: "projects",
  auth: "member",
  query: ListProjectsQuery,
  responses: { 200: listOf(Project) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const createProjectRoute = defineRoute({
  method: "POST",
  path: "/api/projects",
  operationId: "createProject",
  summary: "Create a project in an organization; audited (owner, admin; OQ-071)",
  tag: "projects",
  auth: "member",
  body: CreateProjectBody,
  responses: { 201: ProjectDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const getProjectRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId",
  operationId: "getProject",
  summary: "One project and the caller's permissions on it (anyone who may read it)",
  tag: "projects",
  auth: "member",
  params: ProjectParams,
  responses: { 200: ProjectDetail },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const updateProjectRoute = defineRoute({
  method: "PATCH",
  path: "/api/projects/:projectId",
  operationId: "updateProject",
  summary: "Change project fields; needs If-Match; audited (owner, admin, manager)",
  tag: "projects",
  auth: "member",
  params: ProjectParams,
  body: UpdateProjectBody,
  responses: { 200: ProjectDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "version_conflict"],
});

export const listProjectMembersRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/members",
  operationId: "listProjectMembers",
  summary: "The project's members (anyone who may read the project)",
  tag: "projects",
  auth: "member",
  params: ProjectParams,
  query: ListProjectMembersQuery,
  responses: { 200: listOf(ProjectMember) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const addProjectMemberRoute = defineRoute({
  method: "POST",
  path: "/api/projects/:projectId/members",
  operationId: "addProjectMember",
  summary: "Add an organization member to the project with a role; audited (owner, admin, manager; OQ-072)",
  tag: "projects",
  auth: "member",
  params: ProjectParams,
  body: AddProjectMemberBody,
  responses: { 201: ProjectMember },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "already_member"],
});

export const updateProjectMemberRoute = defineRoute({
  method: "PATCH",
  path: "/api/projects/:projectId/members/:memberId",
  operationId: "updateProjectMember",
  summary: "Change a project member's role; audited (owner, admin, manager)",
  tag: "projects",
  auth: "member",
  params: ProjectMemberParams,
  body: UpdateProjectMemberBody,
  responses: { 200: ProjectMember },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const removeProjectMemberRoute = defineRoute({
  method: "DELETE",
  path: "/api/projects/:projectId/members/:memberId",
  operationId: "removeProjectMember",
  summary: "Remove a project member; audited (owner, admin, manager)",
  tag: "projects",
  auth: "member",
  params: ProjectMemberParams,
  responses: { 204: z.null() },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const PROJECT_ROUTES = [
  listProjectsRoute,
  createProjectRoute,
  getProjectRoute,
  updateProjectRoute,
  listProjectMembersRoute,
  addProjectMemberRoute,
  updateProjectMemberRoute,
  removeProjectMemberRoute,
] as const;
