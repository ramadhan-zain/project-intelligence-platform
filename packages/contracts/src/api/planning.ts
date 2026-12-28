// Milestones, schedule and progress (T-117, FR-5.13, FR-6.2, FR-6.7, AC-13; R-19 – R-21, S-12, S-13). Anyone who
// reads the project's tasks reads these; milestones are created and changed with `project.manage` (OQ-107).
// Progress always comes with the rule and inputs that produced it (FR-6.7, OQ-006).
import { z } from "zod";
import { CanonicalTaskStatus } from "../enums.js";
import { ListQuery, listOf, repeated } from "./list.js";
import { defineRoute } from "./route.js";
import { ListTasksQuery } from "./tasks.js";

const ProjectParams = z.object({ projectId: z.uuid() });
const MilestoneParams = ProjectParams.extend({ milestoneId: z.uuid() });
const CalendarDate = z.iso.date();

export const MILESTONE_STATUSES = ["planned", "active", "completed", "cancelled"] as const;
export const MilestoneStatus = z.enum(MILESTONE_STATUSES);
export type MilestoneStatus = z.infer<typeof MilestoneStatus>;

export const Milestone = z.object({
  id: z.uuid(),
  project_id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  target_date: CalendarDate.nullable(),
  status: MilestoneStatus,
  position: z.number().int(),
  /** Done tasks of all but cancelled ones (OQ-107). */
  task_counts: z.object({ done: z.number().int().nonnegative(), total: z.number().int().nonnegative() }),
  /** Target date before today and not completed or cancelled. */
  is_late: z.boolean(),
  version: z.number().int().positive(),
});
export type Milestone = z.infer<typeof Milestone>;

export const ListMilestonesQuery = z.object({ status: repeated(MilestoneStatus).optional() });

export const CreateMilestoneBody = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000).nullable().optional(),
  target_date: CalendarDate.nullable().optional(),
  status: MilestoneStatus.default("planned"),
  /** Order of the milestone groups; default: after the last one. */
  position: z.number().int().min(0).max(100_000).optional(),
});
export type CreateMilestoneBody = z.infer<typeof CreateMilestoneBody>;

/** Send with `If-Match: <version>`. `null` clears an optional field. */
export const UpdateMilestoneBody = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(5000).nullable().optional(),
    target_date: CalendarDate.nullable().optional(),
    status: MilestoneStatus.optional(),
    position: z.number().int().min(0).max(100_000).optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Give at least one field" });
export type UpdateMilestoneBody = z.infer<typeof UpdateMilestoneBody>;

/** How a bar's start was found (OQ-035). */
export const StartDerivation = z.enum(["start_date", "first_in_progress", "none"]);

export const ScheduleTask = z.object({
  id: z.uuid(),
  title: z.string(),
  external_id: z.string().nullable(),
  status: CanonicalTaskStatus,
  assignee: z.object({ id: z.uuid(), name: z.string(), image: z.string().nullable() }).nullable(),
  milestone_id: z.uuid().nullable(),
  start_date: CalendarDate.nullable(),
  due_date: CalendarDate.nullable(),
  /** The bar: `start_date`, else the first move to `in_progress`, else none (OQ-035). */
  start: CalendarDate.nullable(),
  due: CalendarDate.nullable(),
  start_derivation: StartDerivation,
  /** Status `blocked`, or a blocking task not done or cancelled (as on tasks). */
  is_blocked: z.boolean(),
  /** For `If-Match` when a bar is dragged (T-078). */
  version: z.number().int().positive(),
  /** Source badge: `platform` or the integration's adapter type, and the repository. */
  source: z.object({
    type: z.string(),
    repository: z.object({ id: z.uuid(), name: z.string() }).nullable(),
    url: z.string().nullable(),
  }),
});
export type ScheduleTask = z.infer<typeof ScheduleTask>;

export const ScheduleQuery = ListQuery.extend({
  limit: z.coerce.number().int().min(1).max(100).default(100),
  milestone_id: repeated(z.union([z.literal("none"), z.uuid()])).optional(),
  assignee: repeated(z.union([z.literal("me"), z.literal("none"), z.uuid()])).optional(),
  /** A repository id, or `platform`. */
  repository: repeated(z.union([z.literal("platform"), z.uuid()])).optional(),
  /** Absent: every status but `cancelled` (S-13). */
  status: repeated(CanonicalTaskStatus).optional(),
  // The board's other filters, so the Gantt filters as the board does (T-078); same meaning as on R-10.
  q: ListTasksQuery.shape.q,
  priority: ListTasksQuery.shape.priority,
  type: ListTasksQuery.shape.type,
  label: ListTasksQuery.shape.label,
  blocked: ListTasksQuery.shape.blocked,
  agent: ListTasksQuery.shape.agent,
});
export type ScheduleQuery = z.infer<typeof ScheduleQuery>;

/** A page of tasks, ordered by milestone position then start, with the dependency edges touching them. */
export const ScheduleResponse = listOf(ScheduleTask).extend({
  dependencies: z.array(z.object({ blocking_task_id: z.uuid(), blocked_task_id: z.uuid() })),
});
export type ScheduleResponse = z.infer<typeof ScheduleResponse>;

export const ProgressQuery = z.object({
  milestone_id: z.uuid().optional(),
  /** `1`: add the ids of the tasks the rule counted. */
  explain: z.enum(["0", "1"]).optional(),
});

const Count = z.number().int().nonnegative();

export const ProjectProgress = z.object({
  rule: z.object({
    id: z.enum(["task_count", "priority_weighted"]),
    name: z.string(),
    /** The formula in words, for "How this is counted". */
    formula: z.string(),
    options: z.object({ weights: z.record(z.string(), z.number()).optional() }),
  }),
  /** 0 – 1; null when no task is left to count (OQ-096). */
  value: z.number().min(0).max(1).nullable(),
  inputs: z.object({
    done: Count,
    total: Count,
    /** Cancelled tasks, left out of the count. */
    cancelled_excluded: Count,
    counted: Count,
    weights: z.record(z.string(), z.number()).optional(),
    counted_weight: z.number().optional(),
    done_weight: z.number().optional(),
  }),
  /** On `?explain=1`: the tasks the rule counted (all but cancelled). */
  counted_task_ids: z.array(z.uuid()).optional(),
  /** Every task but cancelled in exactly one tile (OQ-107). */
  tiles: z.object({ done: Count, in_progress: Count, ready: Count, blocked: Count, waiting: Count }),
  milestones: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      target_date: CalendarDate.nullable(),
      status: MilestoneStatus,
      done: Count,
      total: Count,
      is_late: z.boolean(),
    }),
  ),
  /** Status `blocked` or held by an open blocker, oldest first, at most 20. */
  blocked: z.array(
    z.object({
      id: z.uuid(),
      title: z.string(),
      status: CanonicalTaskStatus,
      assignee: z.object({ id: z.uuid(), name: z.string() }).nullable(),
      /** Open tasks that block it. */
      blocked_by: z.array(z.object({ id: z.uuid(), title: z.string() })),
      /** When the task last changed. */
      since: z.iso.datetime({ offset: true }),
    }),
  ),
  blocked_total: Count,
  /** Tasks set to `done` per ISO week (Monday, UTC), oldest first, 12 weeks (OQ-108). */
  trend: z.array(z.object({ week: CalendarDate, done: Count })),
});
export type ProjectProgress = z.infer<typeof ProjectProgress>;

export const listMilestonesRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/milestones",
  operationId: "listMilestones",
  summary: "The project's milestones by position, with task counts and a late flag (R-19)",
  tag: "planning",
  auth: "member",
  params: ProjectParams,
  query: ListMilestonesQuery,
  responses: { 200: z.object({ items: z.array(Milestone) }) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const createMilestoneRoute = defineRoute({
  method: "POST",
  path: "/api/projects/:projectId/milestones",
  operationId: "createMilestone",
  summary: "Create a milestone (project.manage; OQ-107)",
  tag: "planning",
  auth: "member",
  params: ProjectParams,
  body: CreateMilestoneBody,
  responses: { 201: Milestone },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const updateMilestoneRoute = defineRoute({
  method: "PATCH",
  path: "/api/projects/:projectId/milestones/:milestoneId",
  operationId: "updateMilestone",
  summary: "Change a milestone; needs If-Match (project.manage)",
  tag: "planning",
  auth: "member",
  params: MilestoneParams,
  body: UpdateMilestoneBody,
  responses: { 200: Milestone },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "version_conflict"],
});

export const getScheduleRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/schedule",
  operationId: "getSchedule",
  summary: "Tasks with Gantt bar dates and how the start was derived, plus dependency edges (R-20, OQ-035)",
  tag: "planning",
  auth: "member",
  params: ProjectParams,
  query: ScheduleQuery,
  responses: { 200: ScheduleResponse },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const getProgressRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/progress",
  operationId: "getProgress",
  summary:
    "Project progress with its rule and inputs, tiles, milestones, blocked tasks and trend (R-21, FR-6.7)",
  tag: "planning",
  auth: "member",
  params: ProjectParams,
  query: ProgressQuery,
  responses: { 200: ProjectProgress },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const PLANNING_ROUTES = [
  listMilestonesRoute,
  createMilestoneRoute,
  updateMilestoneRoute,
  getScheduleRoute,
  getProgressRoute,
] as const;
