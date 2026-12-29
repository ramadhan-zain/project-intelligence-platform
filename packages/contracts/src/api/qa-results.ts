// QA results, the QA queue, bugs filed from failed results and regressions (T-084, FR-6.4, FR-2.8, AC-22; OQ-013,
// OQ-162 – OQ-165). Reading needs `requirement.read`; recording, editing and filing a bug need `qa_result.write`.
// A result the caller may not read is `404`, whether or not it exists.
import { z } from "zod";
import { ListQuery, listOf, repeated } from "./list.js";
import { defineRoute } from "./route.js";

/** Same values as `QA_TEST_STATUSES` in @pip/db. */
export const QA_RESULT_TEST_STATUSES = ["planned", "in_progress", "completed"] as const;
export const QaTestStatus = z.enum(QA_RESULT_TEST_STATUSES);
export type QaTestStatus = z.infer<typeof QaTestStatus>;
/** Same values as `QA_RESULTS` in @pip/db. */
export const QA_RESULT_OUTCOMES = ["passed", "failed", "blocked", "skipped"] as const;
export const QaOutcome = z.enum(QA_RESULT_OUTCOMES);
export type QaOutcome = z.infer<typeof QaOutcome>;

const ProjectParams = z.object({ projectId: z.uuid() });
const QaResultParams = z.object({ qaResultId: z.uuid() });

const Title = z.string().trim().min(1).max(500);
const Notes = z.string().max(20_000);
const Person = z.object({ id: z.uuid(), name: z.string() });
const Iso = z.iso.datetime({ offset: true });
const TaskRef = z.object({
  id: z.uuid(),
  title: z.string(),
  status: z.string(),
  external_id: z.string().nullable(),
  type: z.string(),
});

export const QaResult = z.object({
  id: z.uuid(),
  project_id: z.uuid(),
  /** What was tested, e.g. the scenario name. */
  title: z.string(),
  test_status: QaTestStatus,
  /** Set exactly when the test is completed. */
  result: QaOutcome.nullable(),
  /** Markdown. */
  notes: z.string(),
  task: TaskRef.nullable(),
  requirement: z.object({ id: z.uuid(), code: z.string(), title: z.string() }).nullable(),
  /** The bug filed from this failed result (OQ-163). */
  bug: z.object({ id: z.uuid(), title: z.string(), status: z.string() }).nullable(),
  /** Failed after an earlier pass on the same task or requirement (OQ-165). */
  regression: z.boolean(),
  tester: Person.nullable(),
  tested_at: Iso.nullable(),
  /** Send it as `If-Match` with a `PATCH`. */
  version: z.number().int().positive(),
  /** The caller may edit it: it is not completed and they may record results. */
  can_edit: z.boolean(),
  /** The caller may file a bug from it: it failed and has none yet. */
  can_file_bug: z.boolean(),
  created_at: Iso,
  updated_at: Iso,
});
export type QaResult = z.infer<typeof QaResult>;

/** A task ready for testing (OQ-162) with what QA tests it against. */
export const QaQueueItem = z.object({
  task: TaskRef,
  requirements: z.array(
    z.object({
      id: z.uuid(),
      code: z.string(),
      title: z.string(),
      /** Of the latest approved version, else of the latest (draft) version (OQ-162). */
      acceptance_criteria: z.string(),
      /** The version the criteria come from. */
      criteria_version: z.number().int().positive(),
      /** Whether that version is approved. */
      criteria_approved: z.boolean(),
    }),
  ),
  pull_requests: z.array(
    z.object({
      id: z.uuid(),
      number: z.number().int(),
      title: z.string(),
      url: z.string(),
      status: z.string(),
    }),
  ),
  /** The task's latest completed result; never `passed` while the task is in the queue. */
  latest_result: z
    .object({ id: z.uuid(), result: QaOutcome, tested_at: Iso, regression: z.boolean() })
    .nullable(),
  /** Bugs filed from the task's results that are neither done nor cancelled. */
  open_bugs: z.number().int().nonnegative(),
});
export type QaQueueItem = z.infer<typeof QaQueueItem>;

export const ListQaResultsQuery = ListQuery.extend({
  task_id: z.uuid().optional(),
  requirement_id: z.uuid().optional(),
  /** The result a bug was filed from. */
  bug_task_id: z.uuid().optional(),
  result: repeated(QaOutcome).optional(),
  /** `true`: only regressions (OQ-165). */
  regression: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});
export type ListQaResultsQuery = z.infer<typeof ListQaResultsQuery>;

const completedHasResult = (b: { test_status?: QaTestStatus; result?: QaOutcome | null }) =>
  b.test_status === undefined
    ? b.result === undefined || b.result === null
    : (b.test_status === "completed") === (b.result !== undefined && b.result !== null);
const RESULT_RULE = {
  message: "A completed test needs a result, and only a completed test has one",
  path: ["result"],
};

/** A new result against a task and/or a requirement of the project; a completed one is tested now. */
export const CreateQaResultBody = z
  .object({
    title: Title,
    task_id: z.uuid().nullable().default(null),
    requirement_id: z.uuid().nullable().default(null),
    test_status: QaTestStatus.default("completed"),
    result: QaOutcome.nullable().default(null),
    notes: Notes.default(""),
  })
  .refine((b) => b.task_id !== null || b.requirement_id !== null, {
    message: "Give a task, a requirement or both",
    path: ["task_id"],
  })
  .refine(completedHasResult, RESULT_RULE);
export type CreateQaResultBody = z.infer<typeof CreateQaResultBody>;

/** Send with `If-Match: <version>`. A completed result is final: record a new one to retest (OQ-163). */
export const UpdateQaResultBody = z
  .object({
    title: Title.optional(),
    notes: Notes.optional(),
    test_status: QaTestStatus.optional(),
    result: QaOutcome.nullable().optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Give at least one field" })
  .refine(completedHasResult, RESULT_RULE);
export type UpdateQaResultBody = z.infer<typeof UpdateQaResultBody>;

/** The bug's title defaults to the result's, its description to the result's notes. */
export const FileQaBugBody = z.object({
  title: Title.nullable().default(null),
  description: z.string().max(100_000).nullable().default(null),
});
export type FileQaBugBody = z.infer<typeof FileQaBugBody>;

export const listQaQueueRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/qa/queue",
  operationId: "listQaQueue",
  summary:
    "Tasks ready for testing with their acceptance criteria and pull requests (requirement.read; OQ-162)",
  tag: "qa",
  auth: "member",
  params: ProjectParams,
  query: ListQuery,
  responses: { 200: listOf(QaQueueItem) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const listQaResultsRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/qa-results",
  operationId: "listQaResults",
  summary: "The project's QA results, latest test first (requirement.read; FR-6.4)",
  tag: "qa",
  auth: "member",
  params: ProjectParams,
  query: ListQaResultsQuery,
  responses: { 200: listOf(QaResult) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const createQaResultRoute = defineRoute({
  method: "POST",
  path: "/api/projects/:projectId/qa-results",
  operationId: "createQaResult",
  summary: "Record a QA result against a task and/or requirement (qa_result.write; AC-22)",
  tag: "qa",
  auth: "member",
  params: ProjectParams,
  body: CreateQaResultBody,
  responses: { 201: QaResult },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const getQaResultRoute = defineRoute({
  method: "GET",
  path: "/api/qa-results/:qaResultId",
  operationId: "getQaResult",
  summary: "One QA result with its task, requirement and bug (requirement.read)",
  tag: "qa",
  auth: "member",
  params: QaResultParams,
  responses: { 200: QaResult },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const updateQaResultRoute = defineRoute({
  method: "PATCH",
  path: "/api/qa-results/:qaResultId",
  operationId: "updateQaResult",
  summary: "Edit or complete a result that is not completed; needs If-Match (qa_result.write; OQ-163)",
  tag: "qa",
  auth: "member",
  params: QaResultParams,
  body: UpdateQaResultBody,
  responses: { 200: QaResult },
  errors: [
    "validation_failed",
    "unauthorized",
    "forbidden",
    "not_found",
    "version_conflict",
    "already_completed",
  ],
});

export const fileQaBugRoute = defineRoute({
  method: "POST",
  path: "/api/qa-results/:qaResultId/bug",
  operationId: "fileQaBug",
  summary: "File a bug (a task type = bug) from a failed result, once (qa_result.write; OQ-163)",
  tag: "qa",
  auth: "member",
  params: QaResultParams,
  body: FileQaBugBody,
  responses: { 201: QaResult },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "not_failed", "bug_filed"],
});

export const QA_ROUTES = [
  listQaQueueRoute,
  listQaResultsRoute,
  createQaResultRoute,
  getQaResultRoute,
  updateQaResultRoute,
  fileQaBugRoute,
] as const;
