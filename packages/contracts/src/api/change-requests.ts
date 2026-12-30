// Change requests and approvals (T-081, FR-5.8, FR-5.9, FR-2.9, BR-011, AC-24; OQ-176 – OQ-178). A change request
// asks to change a requirement that has an approved version; approving it makes the proposed content the next
// version, approved, and keeps the versions before. Reading needs `requirement.read`; creating, editing,
// submitting and withdrawing need `change_request.create`; a decision needs `approval.decide` on a change request;
// asking for and withdrawing an approval needs `project.manage`. The portal routes serve a client whose share has
// `approval` (OQ-178): it reads approved requirements, raises change requests and decides approvals asked of it.
import { z } from "zod";
import { ListQuery, listOf, repeated } from "./list.js";
import { defineRoute } from "./route.js";
import { TaskPriority } from "./tasks.js";

const ProjectParams = z.object({ projectId: z.uuid() });
const ChangeRequestParams = z.object({ changeRequestId: z.uuid() });
const ApprovalParams = z.object({ approvalId: z.uuid() });
const PortalApprovalParams = ProjectParams.extend({ approvalId: z.uuid() });

const Person = z.object({ id: z.uuid(), name: z.string() });
const Iso = z.iso.datetime({ offset: true });
const Title = z.string().trim().min(1).max(500);
const LongText = z.string().max(100_000);
const Comment = z.string().trim().max(5_000).nullable().default(null);

export const CHANGE_REQUEST_STATUSES = [
  "draft",
  "submitted",
  "approved",
  "rejected",
  "implemented",
  "withdrawn",
] as const;
export const ChangeRequestStatus = z.enum(CHANGE_REQUEST_STATUSES);

/** Who raised it: a person, an agent over MCP (agent-generated until a person submits it), a client. */
export const CHANGE_REQUEST_ORIGINS = ["user", "agent", "share"] as const;

/** What the change affects (OQ-011). */
export const ImpactEntry = z.strictObject({
  entity_type: z.string().trim().min(1).max(50),
  entity_id: z.uuid().optional(),
  note: z.string().max(2_000).optional(),
});
export type ImpactEntry = z.infer<typeof ImpactEntry>;

/** The requirement content asked for; absent fields stay as the requirement has them (OQ-176). */
export const ProposedChange = z.strictObject({
  title: Title.optional(),
  description: LongText.optional(),
  acceptance_criteria: LongText.optional(),
  priority: TaskPriority.nullable().optional(),
});
export type ProposedChange = z.infer<typeof ProposedChange>;

export const ChangeRequest = z.object({
  id: z.uuid(),
  project_id: z.uuid(),
  code: z.string(),
  requirement: z.object({ id: z.uuid(), code: z.string(), title: z.string() }).nullable(),
  title: z.string(),
  description: z.string(),
  reason: z.string(),
  impact: z.array(ImpactEntry),
  proposed: ProposedChange.nullable(),
  /** The requirement version the proposal starts from; approval needs it to be the latest still. */
  base_version: z.number().int().positive().nullable(),
  status: ChangeRequestStatus,
  created_by: Person.nullable(),
  created_via: z.enum(CHANGE_REQUEST_ORIGINS),
  /** The internal decision, once taken. */
  decision: z
    .object({
      status: z.enum(["approved", "rejected"]),
      by: Person.nullable(),
      at: Iso,
      comment: z.string().nullable(),
    })
    .nullable(),
  /** The requirement version an approval made (FR-5.9). */
  resulting_version: z.number().int().positive().nullable(),
  /** The caller may edit, submit and withdraw it, and it is open. */
  can_edit: z.boolean(),
  /** The caller may approve or reject it, and it is submitted. */
  can_decide: z.boolean(),
  created_at: Iso,
  updated_at: Iso,
});
export type ChangeRequest = z.infer<typeof ChangeRequest>;

export const ListChangeRequestsQuery = ListQuery.extend({
  status: repeated(ChangeRequestStatus).optional(),
  requirement_id: z.uuid().optional(),
});

const Reason = z.string().max(5_000);

/** A new change request against a requirement with an approved version; a draft unless `submit`. */
export const CreateChangeRequestBody = z.object({
  requirement_id: z.uuid(),
  title: Title,
  description: LongText.default(""),
  reason: Reason.default(""),
  impact: z.array(ImpactEntry).max(100).default([]),
  proposed: ProposedChange.nullable().default(null),
  submit: z.boolean().default(false),
});
export type CreateChangeRequestBody = z.infer<typeof CreateChangeRequestBody>;

/** Edit a draft or submitted change request; a new `proposed` starts from the requirement's latest version. */
export const UpdateChangeRequestBody = z
  .object({
    title: Title.optional(),
    description: LongText.optional(),
    reason: Reason.optional(),
    impact: z.array(ImpactEntry).max(100).optional(),
    proposed: ProposedChange.nullable().optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Give at least one field" });
export type UpdateChangeRequestBody = z.infer<typeof UpdateChangeRequestBody>;

export const DecideBody = z.object({
  decision: z.enum(["approved", "rejected"]),
  comment: Comment,
});
export type DecideBody = z.infer<typeof DecideBody>;

export const APPROVAL_ENTITY_TYPES = [
  "requirement",
  "change_request",
  "deliverable",
  "design_reference",
] as const;
/** What an approval may be asked for here; design references have their own review (T-083). */
export const REQUESTABLE_APPROVAL_TYPES = ["requirement", "change_request", "deliverable"] as const;
export const APPROVAL_TYPES = ["internal", "client"] as const;
export const APPROVAL_STATUSES = ["pending", "approved", "rejected", "withdrawn"] as const;

export const Approval = z.object({
  id: z.uuid(),
  project_id: z.uuid(),
  entity_type: z.enum(APPROVAL_ENTITY_TYPES),
  entity_id: z.uuid(),
  /** The requirement version asked about. */
  entity_version: z.number().int().positive().nullable(),
  /** What the approval is about: a code for requirements and change requests, and a title or name. */
  target: z.object({ code: z.string().nullable(), title: z.string() }),
  approval_type: z.enum(APPROVAL_TYPES),
  status: z.enum(APPROVAL_STATUSES),
  requested_by: Person.nullable(),
  approver: Person.nullable(),
  decided_at: Iso.nullable(),
  comment: z.string().nullable(),
  /** The caller may withdraw it, and it is pending. */
  can_withdraw: z.boolean(),
  created_at: Iso,
});
export type Approval = z.infer<typeof Approval>;

export const ListApprovalsQuery = ListQuery.extend({
  status: repeated(z.enum(APPROVAL_STATUSES)).optional(),
  approval_type: repeated(z.enum(APPROVAL_TYPES)).optional(),
  entity_type: repeated(z.enum(APPROVAL_ENTITY_TYPES)).optional(),
  entity_id: z.uuid().optional(),
});

/**
 * Ask for an approval (OQ-177): of a requirement's latest version, a submitted change request or a deliverable (a
 * milestone). `client` asks the organizations the project is shared with `approval`.
 */
export const RequestApprovalBody = z.object({
  entity_type: z.enum(REQUESTABLE_APPROVAL_TYPES),
  entity_id: z.uuid(),
  approval_type: z.enum(APPROVAL_TYPES),
});
export type RequestApprovalBody = z.infer<typeof RequestApprovalBody>;

/** A requirement as a client reads it: its latest approved version (OQ-178). */
export const PortalRequirement = z.object({
  id: z.uuid(),
  code: z.string(),
  version: z.number().int().positive(),
  title: z.string(),
  description: z.string(),
  acceptance_criteria: z.string(),
  priority: TaskPriority.nullable(),
  approved_at: Iso.nullable(),
});
export type PortalRequirement = z.infer<typeof PortalRequirement>;

/** One approval asked of the client, with what it is about. */
export const PortalApproval = z.object({
  id: z.uuid(),
  entity_type: z.enum(APPROVAL_ENTITY_TYPES),
  entity_version: z.number().int().positive().nullable(),
  status: z.enum(APPROVAL_STATUSES),
  created_at: Iso,
  decided_at: Iso.nullable(),
  comment: z.string().nullable(),
  requirement: PortalRequirement.omit({ approved_at: true }).nullable(),
  change_request: z
    .object({
      id: z.uuid(),
      code: z.string(),
      title: z.string(),
      description: z.string(),
      reason: z.string(),
      proposed: ProposedChange.nullable(),
      status: ChangeRequestStatus,
    })
    .nullable(),
  milestone: z.object({ id: z.uuid(), name: z.string(), status: z.string() }).nullable(),
});
export type PortalApproval = z.infer<typeof PortalApproval>;

/** A client's change request: submitted at once for the project's organization to decide. */
export const CreatePortalChangeRequestBody = CreateChangeRequestBody.omit({ submit: true });
export type CreatePortalChangeRequestBody = z.infer<typeof CreatePortalChangeRequestBody>;

/** A change request as the client who raised it sees it. */
export const PortalChangeRequest = z.object({
  id: z.uuid(),
  code: z.string(),
  requirement_id: z.uuid().nullable(),
  title: z.string(),
  description: z.string(),
  reason: z.string(),
  proposed: ProposedChange.nullable(),
  status: ChangeRequestStatus,
  created_at: Iso,
});
export type PortalChangeRequest = z.infer<typeof PortalChangeRequest>;

const STATE_ERRORS = ["not_open", "not_submitted", "already_decided"] as const;

export const listChangeRequestsRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/change-requests",
  operationId: "listChangeRequests",
  summary: "The project's change requests, latest change first (requirement.read; FR-5.8)",
  tag: "change-requests",
  auth: "member",
  params: ProjectParams,
  query: ListChangeRequestsQuery,
  responses: { 200: listOf(ChangeRequest) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const createChangeRequestRoute = defineRoute({
  method: "POST",
  path: "/api/projects/:projectId/change-requests",
  operationId: "createChangeRequest",
  summary:
    "Raise a change request against a requirement with an approved version; audited (change_request.create; FR-5.8)",
  tag: "change-requests",
  auth: "member",
  params: ProjectParams,
  body: CreateChangeRequestBody,
  responses: { 201: ChangeRequest },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "not_approved"],
});

export const getChangeRequestRoute = defineRoute({
  method: "GET",
  path: "/api/change-requests/:changeRequestId",
  operationId: "getChangeRequest",
  summary: "One change request with its decision (requirement.read)",
  tag: "change-requests",
  auth: "member",
  params: ChangeRequestParams,
  responses: { 200: ChangeRequest },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const updateChangeRequestRoute = defineRoute({
  method: "PATCH",
  path: "/api/change-requests/:changeRequestId",
  operationId: "updateChangeRequest",
  summary: "Edit a draft or submitted change request (change_request.create)",
  tag: "change-requests",
  auth: "member",
  params: ChangeRequestParams,
  body: UpdateChangeRequestBody,
  responses: { 200: ChangeRequest },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "not_open"],
});

export const submitChangeRequestRoute = defineRoute({
  method: "POST",
  path: "/api/change-requests/:changeRequestId/submit",
  operationId: "submitChangeRequest",
  summary: "Submit a draft for decision; audited (change_request.create; OQ-177)",
  tag: "change-requests",
  auth: "member",
  params: ChangeRequestParams,
  responses: { 200: ChangeRequest },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "not_open"],
});

export const withdrawChangeRequestRoute = defineRoute({
  method: "POST",
  path: "/api/change-requests/:changeRequestId/withdraw",
  operationId: "withdrawChangeRequest",
  summary: "Withdraw a draft or submitted change request; audited (change_request.create)",
  tag: "change-requests",
  auth: "member",
  params: ChangeRequestParams,
  responses: { 200: ChangeRequest },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "not_open"],
});

export const decideChangeRequestRoute = defineRoute({
  method: "POST",
  path: "/api/change-requests/:changeRequestId/decision",
  operationId: "decideChangeRequest",
  summary:
    "Approve (the proposal becomes the requirement's next version, approved) or reject; audited " +
    "(approval.decide; FR-5.9, BR-011)",
  tag: "change-requests",
  auth: "member",
  params: ChangeRequestParams,
  body: DecideBody,
  responses: { 200: ChangeRequest },
  errors: [
    "validation_failed",
    "unauthorized",
    "forbidden",
    "not_found",
    ...STATE_ERRORS,
    "nothing_proposed",
    "version_superseded",
  ],
});

export const listApprovalsRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/approvals",
  operationId: "listApprovals",
  summary: "The project's approvals, internal and asked of clients, newest first (project.read; FR-2.9)",
  tag: "change-requests",
  auth: "member",
  params: ProjectParams,
  query: ListApprovalsQuery,
  responses: { 200: listOf(Approval) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const requestApprovalRoute = defineRoute({
  method: "POST",
  path: "/api/projects/:projectId/approvals",
  operationId: "requestApproval",
  summary: "Ask for an approval, internal or of a client; audited (project.manage; OQ-037, OQ-177)",
  tag: "change-requests",
  auth: "member",
  params: ProjectParams,
  body: RequestApprovalBody,
  responses: { 201: Approval },
  errors: [
    "validation_failed",
    "unauthorized",
    "forbidden",
    "not_found",
    ...STATE_ERRORS,
    "already_requested",
  ],
});

export const withdrawApprovalRoute = defineRoute({
  method: "POST",
  path: "/api/approvals/:approvalId/withdraw",
  operationId: "withdrawApproval",
  summary: "Withdraw a pending approval request; audited (project.manage)",
  tag: "change-requests",
  auth: "member",
  params: ApprovalParams,
  responses: { 200: Approval },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "not_open"],
});

export const listPortalRequirementsRoute = defineRoute({
  method: "GET",
  path: "/api/portal/projects/:projectId/requirements",
  operationId: "listPortalRequirements",
  summary:
    "The shared project's approved requirements, each at its latest approved version (approval; OQ-178)",
  tag: "sharing",
  auth: "member",
  params: ProjectParams,
  responses: { 200: z.object({ items: z.array(PortalRequirement) }) },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const getPortalApprovalRoute = defineRoute({
  method: "GET",
  path: "/api/portal/projects/:projectId/approvals/:approvalId",
  operationId: "getPortalApproval",
  summary: "One approval asked of the client, with what it is about",
  tag: "sharing",
  auth: "member",
  params: PortalApprovalParams,
  responses: { 200: PortalApproval },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const decidePortalApprovalRoute = defineRoute({
  method: "POST",
  path: "/api/portal/projects/:projectId/approvals/:approvalId/decision",
  operationId: "decidePortalApproval",
  summary: "Approve or reject an approval asked of the client; audited (approval; AC-24, OQ-178)",
  tag: "sharing",
  auth: "member",
  params: PortalApprovalParams,
  body: DecideBody,
  responses: { 200: PortalApproval },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "not_open", "already_decided"],
});

export const createPortalChangeRequestRoute = defineRoute({
  method: "POST",
  path: "/api/portal/projects/:projectId/change-requests",
  operationId: "createPortalChangeRequest",
  summary: "Raise a change request as a client, submitted at once; audited (approval; AC-24, OQ-178)",
  tag: "sharing",
  auth: "member",
  params: ProjectParams,
  body: CreatePortalChangeRequestBody,
  responses: { 201: PortalChangeRequest },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "not_approved"],
});

export const CHANGE_REQUEST_ROUTES = [
  listChangeRequestsRoute,
  createChangeRequestRoute,
  getChangeRequestRoute,
  updateChangeRequestRoute,
  submitChangeRequestRoute,
  withdrawChangeRequestRoute,
  decideChangeRequestRoute,
  listApprovalsRoute,
  requestApprovalRoute,
  withdrawApprovalRoute,
  listPortalRequirementsRoute,
  getPortalApprovalRoute,
  decidePortalApprovalRoute,
  createPortalChangeRequestRoute,
] as const;
