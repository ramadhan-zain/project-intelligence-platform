// Requirements, versions, diff, approval decisions and task links (T-080, FR-2.3, FR-5.6, FR-5.7, FR-5.11, AC-11,
// AC-12; OQ-152 – OQ-155). Reading needs `requirement.read`; creating, editing and setting a status need
// `requirement.create`; a decision needs `approval.decide` on a requirement; linking a task needs `task.write`.
// An edit of the content makes the next version, a draft; an approved version never changes. Once a version is
// approved the content changes only through an approved change request (T-081, BR-011, OQ-176).
import { z } from "zod";
import { DiffLine } from "./documents.js";
import { ListQuery, listOf, repeated, sortBy } from "./list.js";
import { defineRoute } from "./route.js";
import { TaskPriority } from "./tasks.js";

const ProjectParams = z.object({ projectId: z.uuid() });
const RequirementParams = z.object({ requirementId: z.uuid() });
const VersionParams = RequirementParams.extend({ version: z.coerce.number().int().min(1) });
const LinkParams = RequirementParams.extend({ taskId: z.uuid() });
const TaskParams = z.object({ taskId: z.uuid() });

export const REQUIREMENT_STATUSES = [
  "draft",
  "in_review",
  "approved",
  "implemented",
  "verified",
  "obsolete",
] as const;
export const RequirementStatus = z.enum(REQUIREMENT_STATUSES);

export const REQUIREMENT_APPROVAL_STATUSES = ["not_requested", "pending", "approved", "rejected"] as const;
export const RequirementApprovalStatus = z.enum(REQUIREMENT_APPROVAL_STATUSES);

/** Statuses `PATCH` sets on the requirement without a new version (OQ-155). */
export const REQUIREMENT_SET_STATUSES = ["implemented", "verified", "obsolete"] as const;

/** Content fields; a change of any of them makes the next version (OQ-153). */
export const REQUIREMENT_CONTENT_FIELDS = [
  "title",
  "description",
  "acceptance_criteria",
  "priority",
] as const;
export type RequirementContentField = (typeof REQUIREMENT_CONTENT_FIELDS)[number];

/** `REQ-12`, `AUTH.3`: a letter, then letters, digits, `_`, `.` or `-`. */
const RequirementCode = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z][A-Za-z0-9_.-]*$/, "Start with a letter; use letters, digits, _, . or -");
const Title = z.string().trim().min(1).max(500);
const LongText = z.string().max(100_000);
const Person = z.object({ id: z.uuid(), name: z.string() });
const Iso = z.iso.datetime({ offset: true });

export const Requirement = z.object({
  id: z.uuid(),
  project_id: z.uuid(),
  code: z.string(),
  title: z.string(),
  description: z.string(),
  acceptance_criteria: z.string(),
  priority: TaskPriority.nullable(),
  status: RequirementStatus,
  /** Approval of the latest version. */
  approval_status: RequirementApprovalStatus,
  /** The latest version; send it as `If-Match` with a `PATCH`. */
  version: z.number().int().positive(),
  linked_tasks: z.number().int().nonnegative(),
  created_by: Person.nullable(),
  /** The caller may edit the requirement and set its status. */
  can_edit: z.boolean(),
  /** The caller may approve or reject the latest version, and it is open for a decision. */
  can_decide: z.boolean(),
  /** The caller may link tasks to the requirement and unlink them. */
  can_link: z.boolean(),
  /** A version is approved: the content changes only through a change request (OQ-176). */
  change_request_required: z.boolean(),
  /** The caller may raise a change request against it (`change_request.create`), and it has an approved version. */
  can_propose_change: z.boolean(),
  /** The caller may ask for an approval of the latest version, internal or of a client (`project.manage`). */
  can_request_approval: z.boolean(),
  created_at: Iso,
  updated_at: Iso,
});
export type Requirement = z.infer<typeof Requirement>;

export const LinkedTask = z.object({
  id: z.uuid(),
  title: z.string(),
  status: z.string(),
  external_id: z.string().nullable(),
  linked_at: Iso,
});
export type LinkedTask = z.infer<typeof LinkedTask>;

export const RequirementDetail = Requirement.extend({
  /** The latest approved version, if any: what was agreed. */
  approved_version: z.number().int().positive().nullable(),
  tasks: z.array(LinkedTask),
});
export type RequirementDetail = z.infer<typeof RequirementDetail>;

export const REQUIREMENT_SORT_FIELDS = ["code", "updated_at"] as const;

export const ListRequirementsQuery = ListQuery.extend({
  /** Matches the code or the title, case-insensitive. */
  q: z.string().trim().min(1).max(200).optional(),
  status: repeated(RequirementStatus).optional(),
  approval_status: repeated(RequirementApprovalStatus).optional(),
  sort: sortBy(REQUIREMENT_SORT_FIELDS).default("code"),
});
export type ListRequirementsQuery = z.infer<typeof ListRequirementsQuery>;

/** A new requirement, version 1, a draft. Without `code` it gets the project's next `REQ-<n>` (OQ-155). */
export const CreateRequirementBody = z.object({
  code: RequirementCode.optional(),
  title: Title,
  description: LongText.default(""),
  acceptance_criteria: LongText.default(""),
  priority: TaskPriority.nullable().default(null),
});
export type CreateRequirementBody = z.infer<typeof CreateRequirementBody>;

/**
 * Send with `If-Match: <version>`. Content fields make the next version, a draft not requested for approval, until
 * a version is approved (then `409 change_request_required`); `status` alone changes the requirement only
 * (`implemented` and `verified` need the latest version approved).
 */
export const UpdateRequirementBody = z
  .object({
    title: Title.optional(),
    description: LongText.optional(),
    acceptance_criteria: LongText.optional(),
    priority: TaskPriority.nullable().optional(),
    status: z.enum(REQUIREMENT_SET_STATUSES).optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Give at least one field" })
  .refine((b) => b.status === undefined || REQUIREMENT_CONTENT_FIELDS.every((f) => b[f] === undefined), {
    message: "Change the content or the status, not both",
    path: ["status"],
  });
export type UpdateRequirementBody = z.infer<typeof UpdateRequirementBody>;

/** One version of a requirement (FR-5.6); version 1 is the creation. */
export const RequirementVersion = z.object({
  version: z.number().int().positive(),
  title: z.string(),
  description: z.string(),
  acceptance_criteria: z.string(),
  priority: TaskPriority.nullable(),
  status: RequirementStatus,
  approval_status: RequirementApprovalStatus,
  /** Content fields that differ from the version before. */
  changed_fields: z.array(z.enum(REQUIREMENT_CONTENT_FIELDS)),
  changed_by: Person.nullable(),
  approved_by: Person.nullable(),
  approved_at: Iso.nullable(),
  created_at: Iso,
});
export type RequirementVersion = z.infer<typeof RequirementVersion>;

export const DiffRequirementQuery = z.object({
  from: z.coerce.number().int().min(1),
  to: z.coerce.number().int().min(1),
});

/** Two versions and a line diff of each text field (`null` when too large to compare). */
export const RequirementDiff = z.object({
  from: RequirementVersion,
  to: RequirementVersion,
  fields: z.object({
    title: z.array(DiffLine).nullable(),
    description: z.array(DiffLine).nullable(),
    acceptance_criteria: z.array(DiffLine).nullable(),
    priority: z.array(DiffLine).nullable(),
  }),
});
export type RequirementDiff = z.infer<typeof RequirementDiff>;

/** Approve or reject the latest version (OQ-154). */
export const DecideRequirementBody = z.object({
  decision: z.enum(["approved", "rejected"]),
  comment: z.string().trim().max(5_000).nullable().default(null),
});
export type DecideRequirementBody = z.infer<typeof DecideRequirementBody>;

/** A requirement linked to a task, as the task shows it (FR-5.11). */
export const TaskRequirement = z.object({
  id: z.uuid(),
  code: z.string(),
  title: z.string(),
  status: RequirementStatus,
  approval_status: RequirementApprovalStatus,
  version: z.number().int().positive(),
  linked_at: Iso,
});
export type TaskRequirement = z.infer<typeof TaskRequirement>;

export const TaskRequirements = z.object({
  items: z.array(TaskRequirement),
  /** The caller may link and unlink requirements of this task. */
  can_link: z.boolean(),
});
export type TaskRequirements = z.infer<typeof TaskRequirements>;

export const listRequirementsRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/requirements",
  operationId: "listRequirements",
  summary: "The project's requirements, filtered and sorted (requirement.read; FR-5.6)",
  tag: "requirements",
  auth: "member",
  params: ProjectParams,
  query: ListRequirementsQuery,
  responses: { 200: listOf(Requirement) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const createRequirementRoute = defineRoute({
  method: "POST",
  path: "/api/projects/:projectId/requirements",
  operationId: "createRequirement",
  summary: "Create a requirement, version 1 as a draft (requirement.create; FR-2.3, FR-5.7)",
  tag: "requirements",
  auth: "member",
  params: ProjectParams,
  body: CreateRequirementBody,
  responses: { 201: RequirementDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "code_taken"],
});

export const getRequirementRoute = defineRoute({
  method: "GET",
  path: "/api/requirements/:requirementId",
  operationId: "getRequirement",
  summary: "One requirement with its linked tasks (requirement.read)",
  tag: "requirements",
  auth: "member",
  params: RequirementParams,
  responses: { 200: RequirementDetail },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const updateRequirementRoute = defineRoute({
  method: "PATCH",
  path: "/api/requirements/:requirementId",
  operationId: "updateRequirement",
  summary:
    "Edit a requirement (the next version, a draft) or set its status; needs If-Match (requirement.create; AC-11)",
  tag: "requirements",
  auth: "member",
  params: RequirementParams,
  body: UpdateRequirementBody,
  responses: { 200: RequirementDetail },
  errors: [
    "validation_failed",
    "unauthorized",
    "forbidden",
    "not_found",
    "version_conflict",
    "not_approved",
    "change_request_required",
  ],
});

export const listRequirementVersionsRoute = defineRoute({
  method: "GET",
  path: "/api/requirements/:requirementId/versions",
  operationId: "listRequirementVersions",
  summary: "The requirement's versions, newest first (FR-5.6, AC-11)",
  tag: "requirements",
  auth: "member",
  params: RequirementParams,
  query: ListQuery,
  responses: { 200: listOf(RequirementVersion) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const getRequirementVersionRoute = defineRoute({
  method: "GET",
  path: "/api/requirements/:requirementId/versions/:version",
  operationId: "getRequirementVersion",
  summary: "One version of the requirement",
  tag: "requirements",
  auth: "member",
  params: VersionParams,
  responses: { 200: RequirementVersion },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const diffRequirementRoute = defineRoute({
  method: "GET",
  path: "/api/requirements/:requirementId/diff",
  operationId: "diffRequirement",
  summary: "Compare two versions of the requirement, field by field and line by line",
  tag: "requirements",
  auth: "member",
  params: RequirementParams,
  query: DiffRequirementQuery,
  responses: { 200: RequirementDiff },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const decideRequirementVersionRoute = defineRoute({
  method: "POST",
  path: "/api/requirements/:requirementId/versions/:version/decision",
  operationId: "decideRequirementVersion",
  summary:
    "Approve or reject the latest version; an approved version is frozen; audited (approval.decide; FR-5.7, OQ-154)",
  tag: "requirements",
  auth: "member",
  params: VersionParams,
  body: DecideRequirementBody,
  responses: { 200: RequirementDetail },
  errors: [
    "validation_failed",
    "unauthorized",
    "forbidden",
    "not_found",
    "already_decided",
    "version_superseded",
  ],
});

export const linkRequirementTaskRoute = defineRoute({
  method: "PUT",
  path: "/api/requirements/:requirementId/tasks/:taskId",
  operationId: "linkRequirementTask",
  summary:
    "Link a task of the same project to the requirement; linking twice changes nothing (task.write; FR-5.11)",
  tag: "requirements",
  auth: "member",
  params: LinkParams,
  responses: { 200: RequirementDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const unlinkRequirementTaskRoute = defineRoute({
  method: "DELETE",
  path: "/api/requirements/:requirementId/tasks/:taskId",
  operationId: "unlinkRequirementTask",
  summary: "Remove the link between the requirement and the task (task.write)",
  tag: "requirements",
  auth: "member",
  params: LinkParams,
  responses: { 204: z.null() },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const listTaskRequirementsRoute = defineRoute({
  method: "GET",
  path: "/api/tasks/:taskId/requirements",
  operationId: "listTaskRequirements",
  summary: "The requirements linked to the task (requirement.read; FR-5.11, AC-12)",
  tag: "requirements",
  auth: "member",
  params: TaskParams,
  responses: { 200: TaskRequirements },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const REQUIREMENT_ROUTES = [
  listRequirementsRoute,
  createRequirementRoute,
  getRequirementRoute,
  updateRequirementRoute,
  listRequirementVersionsRoute,
  getRequirementVersionRoute,
  diffRequirementRoute,
  decideRequirementVersionRoute,
  linkRequirementTaskRoute,
  unlinkRequirementTaskRoute,
  listTaskRequirementsRoute,
] as const;
