// Design references: publish, review, approve, design feedback and implementation progress (T-083, FR-6.3, AC-21;
// OQ-012, OQ-053, OQ-156 – OQ-160). Reading needs `requirement.read`; publishing, editing and asking for a review
// need `design_reference.write`; a decision needs `approval.decide` on a design reference; a comment needs
// `comment.write`. A reference the caller may not read is `404`, whether or not it exists.
import { z } from "zod";
import { ListQuery, listOf, repeated } from "./list.js";
import { RequirementApprovalStatus } from "./requirements.js";
import { defineRoute } from "./route.js";

const ProjectParams = z.object({ projectId: z.uuid() });
const DesignReferenceParams = z.object({ designReferenceId: z.uuid() });

const Title = z.string().trim().min(1).max(500);
const Url = z
  .string()
  .trim()
  .max(2_000)
  .regex(/^https?:\/\/\S+$/, "Give an http:// or https:// link");
const Person = z.object({ id: z.uuid(), name: z.string() });
const UserSummary = z.object({ id: z.uuid(), name: z.string(), image: z.string().nullable() });
const Iso = z.iso.datetime({ offset: true });

/** What implementing the design has reached (OQ-159): its task and the tasks linked to its requirement. */
export const DesignProgress = z.object({
  /** Tasks counted, cancelled ones left out. */
  total: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  /** In progress, in review, blocked or done. */
  started: z.number().int().nonnegative(),
});
export type DesignProgress = z.infer<typeof DesignProgress>;

export const DesignReference = z.object({
  id: z.uuid(),
  project_id: z.uuid(),
  title: z.string(),
  url: z.string(),
  requirement: z.object({ id: z.uuid(), code: z.string(), title: z.string() }).nullable(),
  task: z
    .object({ id: z.uuid(), title: z.string(), status: z.string(), external_id: z.string().nullable() })
    .nullable(),
  approval_status: RequirementApprovalStatus,
  progress: DesignProgress,
  /** Work on it started while the design is not approved: an outstanding design dependency (OQ-160). */
  outstanding: z.boolean(),
  comments: z.number().int().nonnegative(),
  /** Send it as `If-Match` with a `PATCH`. */
  version: z.number().int().positive(),
  created_by: Person.nullable(),
  /** The caller may edit the reference and ask for its review. */
  can_edit: z.boolean(),
  /** The caller may approve or reject it, and a review is pending. */
  can_decide: z.boolean(),
  /** The caller may comment on it. */
  can_comment: z.boolean(),
  created_at: Iso,
  updated_at: Iso,
});
export type DesignReference = z.infer<typeof DesignReference>;

/** A review request and its decision. */
export const DesignApproval = z.object({
  id: z.uuid(),
  status: z.enum(["pending", "approved", "rejected", "withdrawn"]),
  requested_by: Person.nullable(),
  approver: Person.nullable(),
  comment: z.string().nullable(),
  decided_at: Iso.nullable(),
  created_at: Iso,
});
export type DesignApproval = z.infer<typeof DesignApproval>;

export const DesignReferenceDetail = DesignReference.extend({
  /** Review requests and decisions, newest first. */
  approvals: z.array(DesignApproval),
});
export type DesignReferenceDetail = z.infer<typeof DesignReferenceDetail>;

export const ListDesignReferencesQuery = ListQuery.extend({
  /** Matches the title, case-insensitive. */
  q: z.string().trim().min(1).max(200).optional(),
  requirement_id: z.uuid().optional(),
  task_id: z.uuid().optional(),
  approval_status: repeated(RequirementApprovalStatus).optional(),
  /** `true`: only outstanding design dependencies (OQ-160). */
  outstanding: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});
export type ListDesignReferencesQuery = z.infer<typeof ListDesignReferencesQuery>;

/** A new reference, not yet requested for review; the requirement and task must be in the project. */
export const CreateDesignReferenceBody = z.object({
  title: Title,
  url: Url,
  requirement_id: z.uuid().nullable().default(null),
  task_id: z.uuid().nullable().default(null),
});
export type CreateDesignReferenceBody = z.infer<typeof CreateDesignReferenceBody>;

/** Send with `If-Match: <version>`. A new URL withdraws a pending review and needs a new one (OQ-157). */
export const UpdateDesignReferenceBody = z
  .object({
    title: Title.optional(),
    url: Url.optional(),
    requirement_id: z.uuid().nullable().optional(),
    task_id: z.uuid().nullable().optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Give at least one field" });
export type UpdateDesignReferenceBody = z.infer<typeof UpdateDesignReferenceBody>;

/** Approve or reject the pending review (OQ-157). */
export const DecideDesignReferenceBody = z.object({
  decision: z.enum(["approved", "rejected"]),
  comment: z.string().trim().max(5_000).nullable().default(null),
});
export type DecideDesignReferenceBody = z.infer<typeof DecideDesignReferenceBody>;

/** Design feedback (OQ-158). */
export const DesignComment = z.object({
  id: z.uuid(),
  author: UserSummary,
  /** Markdown. */
  body: z.string(),
  created_at: Iso,
});
export type DesignComment = z.infer<typeof DesignComment>;

export const CreateDesignCommentBody = z.object({ body: z.string().trim().min(1).max(20_000) });
export type CreateDesignCommentBody = z.infer<typeof CreateDesignCommentBody>;

export const listDesignReferencesRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/design-references",
  operationId: "listDesignReferences",
  summary: "The project's design references, latest change first, with progress (requirement.read; FR-6.3)",
  tag: "design",
  auth: "member",
  params: ProjectParams,
  query: ListDesignReferencesQuery,
  responses: { 200: listOf(DesignReference) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const createDesignReferenceRoute = defineRoute({
  method: "POST",
  path: "/api/projects/:projectId/design-references",
  operationId: "createDesignReference",
  summary: "Publish a design reference for a requirement or task (design_reference.write; AC-21)",
  tag: "design",
  auth: "member",
  params: ProjectParams,
  body: CreateDesignReferenceBody,
  responses: { 201: DesignReferenceDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const getDesignReferenceRoute = defineRoute({
  method: "GET",
  path: "/api/design-references/:designReferenceId",
  operationId: "getDesignReference",
  summary: "One design reference with its progress and review history (requirement.read)",
  tag: "design",
  auth: "member",
  params: DesignReferenceParams,
  responses: { 200: DesignReferenceDetail },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const updateDesignReferenceRoute = defineRoute({
  method: "PATCH",
  path: "/api/design-references/:designReferenceId",
  operationId: "updateDesignReference",
  summary: "Edit a design reference; a new URL withdraws its review; needs If-Match (design_reference.write)",
  tag: "design",
  auth: "member",
  params: DesignReferenceParams,
  body: UpdateDesignReferenceBody,
  responses: { 200: DesignReferenceDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "version_conflict"],
});

export const requestDesignReviewRoute = defineRoute({
  method: "POST",
  path: "/api/design-references/:designReferenceId/review",
  operationId: "requestDesignReview",
  summary: "Ask for a review; asking again while pending changes nothing (design_reference.write; OQ-157)",
  tag: "design",
  auth: "member",
  params: DesignReferenceParams,
  responses: { 200: DesignReferenceDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "already_decided"],
});

export const decideDesignReferenceRoute = defineRoute({
  method: "POST",
  path: "/api/design-references/:designReferenceId/decision",
  operationId: "decideDesignReference",
  summary: "Approve or reject the pending review, once; audited (approval.decide; OQ-053, OQ-157)",
  tag: "design",
  auth: "member",
  params: DesignReferenceParams,
  body: DecideDesignReferenceBody,
  responses: { 200: DesignReferenceDetail },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "already_decided", "not_in_review"],
});

export const listDesignCommentsRoute = defineRoute({
  method: "GET",
  path: "/api/design-references/:designReferenceId/comments",
  operationId: "listDesignComments",
  summary: "Design feedback on the reference, oldest first (requirement.read; OQ-158)",
  tag: "design",
  auth: "member",
  params: DesignReferenceParams,
  query: ListQuery,
  responses: { 200: listOf(DesignComment) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const createDesignCommentRoute = defineRoute({
  method: "POST",
  path: "/api/design-references/:designReferenceId/comments",
  operationId: "createDesignComment",
  summary: "Comment on a design reference (comment.write; OQ-158)",
  tag: "design",
  auth: "member",
  params: DesignReferenceParams,
  body: CreateDesignCommentBody,
  responses: { 201: DesignComment },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const DESIGN_REFERENCE_ROUTES = [
  listDesignReferencesRoute,
  createDesignReferenceRoute,
  getDesignReferenceRoute,
  updateDesignReferenceRoute,
  requestDesignReviewRoute,
  decideDesignReferenceRoute,
  listDesignCommentsRoute,
  createDesignCommentRoute,
] as const;
