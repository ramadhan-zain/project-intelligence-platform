// The traceability chain of a requirement (T-085, FR-5.10; OQ-184 – OQ-187): design specification → tasks →
// branches / pull requests → merged → QA results → client acceptance, each step `done`, `in_progress`, `failed` or a
// `gap`. Reading needs `requirement.read` (members only, OQ-187); linking a specification document needs
// `document.write` (OQ-185).
import { z } from "zod";
import { DocumentVisibility } from "../enums.js";
import { APPROVAL_STATUSES } from "./change-requests.js";
import { QaOutcome, QaTestStatus } from "./qa-results.js";
import { RequirementApprovalStatus, RequirementStatus } from "./requirements.js";
import { defineRoute } from "./route.js";
import { TaskGitActivity } from "./task-links.js";

const RequirementParams = z.object({ requirementId: z.uuid() });
const SpecificationParams = RequirementParams.extend({ documentId: z.uuid() });
const Iso = z.iso.datetime({ offset: true });
const Person = z.object({ id: z.uuid(), name: z.string() });

/** Same values as `TRACE_STEPS` in @pip/domain, in chain order. */
export const TRACE_STEPS = ["specification", "task", "code", "merged", "qa", "client_acceptance"] as const;
export const TraceStep = z.enum(TRACE_STEPS);
export type TraceStep = z.infer<typeof TraceStep>;
/** Same values as `TRACE_STATES` in @pip/domain. */
export const TRACE_STATES = ["gap", "failed", "in_progress", "done"] as const;
export const TraceState = z.enum(TRACE_STATES);
export type TraceState = z.infer<typeof TraceState>;

export const TraceSpecification = z.object({
  id: z.uuid(),
  title: z.string(),
  visibility: DocumentVisibility,
  linked_at: Iso,
});
export type TraceSpecification = z.infer<typeof TraceSpecification>;

export const TraceDesignReference = z.object({
  id: z.uuid(),
  title: z.string(),
  url: z.string(),
  approval_status: RequirementApprovalStatus,
});

export const TraceQaResult = z.object({
  id: z.uuid(),
  title: z.string(),
  /** The task tested; null for a test of the requirement alone. */
  task_id: z.uuid().nullable(),
  test_status: QaTestStatus,
  result: QaOutcome.nullable(),
  tested_at: Iso.nullable(),
  regression: z.boolean(),
});
export type TraceQaResult = z.infer<typeof TraceQaResult>;

export const TraceTask = z.object({
  id: z.uuid(),
  title: z.string(),
  status: z.string(),
  external_id: z.string().nullable(),
  /** A `cancelled` task is shown and never counted (OQ-186). */
  counted: z.boolean(),
  code: TraceState,
  merged: TraceState,
  qa: TraceState,
  git: TaskGitActivity,
});
export type TraceTask = z.infer<typeof TraceTask>;

export const TraceClientApproval = z.object({
  id: z.uuid(),
  version: z.number().int().positive().nullable(),
  status: z.enum(APPROVAL_STATUSES),
  approver: Person.nullable(),
  decided_at: Iso.nullable(),
  comment: z.string().nullable(),
  created_at: Iso,
});
export type TraceClientApproval = z.infer<typeof TraceClientApproval>;

export const RequirementTrace = z.object({
  requirement: z.object({
    id: z.uuid(),
    code: z.string(),
    title: z.string(),
    status: RequirementStatus,
    version: z.number().int().positive(),
    approved_version: z.number().int().positive().nullable(),
  }),
  /** The version client acceptance is judged on: the latest approved one, else the latest (OQ-186). */
  judged_version: z.number().int().positive(),
  /** Every step, in chain order. */
  steps: z.array(z.object({ step: TraceStep, state: TraceState })),
  /** Linked `specification` documents the caller reads (OQ-184). */
  specifications: z.array(TraceSpecification),
  design_references: z.array(TraceDesignReference),
  tasks: z.array(TraceTask),
  /** QA results of the requirement and of its tasks, latest test first. */
  qa_results: z.array(TraceQaResult),
  /** Client approvals of the requirement, newest first. */
  client_approvals: z.array(TraceClientApproval),
  /** The caller may link specification documents and unlink them (`document.write`). */
  can_link_specification: z.boolean(),
});
export type RequirementTrace = z.infer<typeof RequirementTrace>;

export const getRequirementTraceRoute = defineRoute({
  method: "GET",
  path: "/api/requirements/:requirementId/trace",
  operationId: "getRequirementTrace",
  summary: "The requirement's traceability chain, each step done, in progress, failed or a gap (FR-5.10)",
  tag: "requirements",
  auth: "member",
  params: RequirementParams,
  responses: { 200: RequirementTrace },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const linkRequirementSpecificationRoute = defineRoute({
  method: "PUT",
  path: "/api/requirements/:requirementId/specifications/:documentId",
  operationId: "linkRequirementSpecification",
  summary:
    "Link a specification document of the same project to the requirement; linking twice changes nothing (document.write; OQ-185)",
  tag: "requirements",
  auth: "member",
  params: SpecificationParams,
  responses: { 200: RequirementTrace },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const unlinkRequirementSpecificationRoute = defineRoute({
  method: "DELETE",
  path: "/api/requirements/:requirementId/specifications/:documentId",
  operationId: "unlinkRequirementSpecification",
  summary: "Remove the link between the requirement and the specification document (document.write)",
  tag: "requirements",
  auth: "member",
  params: SpecificationParams,
  responses: { 204: z.null() },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const TRACEABILITY_ROUTES = [
  getRequirementTraceRoute,
  linkRequirementSpecificationRoute,
  unlinkRequirementSpecificationRoute,
] as const;
