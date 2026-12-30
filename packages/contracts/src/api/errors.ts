import { z } from "zod";

/**
 * Error codes of the REST API and the HTTP status each one answers with (rest-api-contract.md §Errors).
 * `bad_request` covers malformed requests that are not a schema violation (invalid JSON, wrong content type).
 */
export const API_ERROR_STATUS = {
  bad_request: 400,
  validation_failed: 400,
  unauthorized: 401,
  /** Sign-in with a wrong e-mail or password; never says which (T-030). */
  invalid_credentials: 401,
  forbidden: 403,
  /** Accepting an invitation while signed in with another e-mail than the invited one (OQ-064). */
  email_mismatch: 403,
  not_found: 404,
  version_conflict: 409,
  /** Sign-up with an e-mail that already has an account (T-030). */
  email_taken: 409,
  /** Inviting an e-mail that already belongs to a member of the organization (OQ-063), or adding a project member
   * who is one already (OQ-072). */
  already_member: 409,
  /** Inviting an e-mail that already has a pending invitation; resend it instead (OQ-063). */
  invitation_exists: 409,
  /** Changing an organization's slug to one another organization uses (OQ-069). */
  slug_taken: 409,
  /** Demoting, suspending or removing the organization's last active owner (OQ-067). */
  last_owner: 409,
  /** Registering a repository the organization has registered already (OQ-075). */
  already_registered: 409,
  /** Removing a member who is still a task assignee, project manager or API token holder; suspend instead (OQ-068). */
  member_in_use: 409,
  /** Adding a task dependency that exists already (OQ-092). */
  dependency_exists: 409,
  /** Adding a task dependency that would close a cycle; the message names the path (OQ-092). */
  dependency_cycle: 409,
  /** Creating a requirement with a code another requirement of the project has (T-080). */
  code_taken: 409,
  /** Deciding on a requirement version that was approved or rejected already (T-080, OQ-154). */
  already_decided: 409,
  /** Deciding on a requirement version that is no longer the latest one (T-080, OQ-154). */
  version_superseded: 409,
  /** Setting a requirement `implemented` or `verified` while its latest version is not approved (T-080, OQ-155), or
   * raising a change request against a requirement without an approved version (T-081, OQ-176). */
  not_approved: 409,
  /** Editing the content of a requirement that has an approved version: raise a change request (T-081, OQ-176). */
  change_request_required: 409,
  /** Changing a change request or approval that is decided or withdrawn already (T-081, OQ-177). */
  not_open: 409,
  /** Deciding on a change request that is still a draft (T-081, OQ-177). */
  not_submitted: 409,
  /** Approving a change request that proposes no requirement content (T-081, OQ-176). */
  nothing_proposed: 409,
  /** Asking for an approval that is pending already (T-081, OQ-177). */
  already_requested: 409,
  /** Approving or rejecting a design reference nobody asked to review (T-083, OQ-157). */
  not_in_review: 409,
  /** Editing a QA result that is completed: retest by recording a new one (T-084, OQ-163). */
  already_completed: 409,
  /** Filing a bug from a QA result that did not fail (T-084, OQ-163). */
  not_failed: 409,
  /** Filing a second bug from the same failed QA result (T-084, OQ-163). */
  bug_filed: 409,
  /** Invitation link expired, revoked, declined or already accepted; the message names the state (OQ-064). */
  /** Starting a sync of a repository that has no integration yet (OQ-130). */
  no_integration: 409,
  /** Starting a sync of a repository whose every integration is paused (OQ-130). */
  integration_paused: 409,
  invitation_unavailable: 410,
  /** Sharing a project with an organization that holds a live share of it already (T-082, OQ-166). */
  already_shared: 409,
  source_owned: 422,
  /** Too many auth requests from one client; `Retry-After` says when to retry (OQ-058). */
  /** A path held by several repositories of the project: name the repository (T-066, as MCP's `ambiguous`). */
  ambiguous: 409,
  rate_limited: 429,
  internal: 500,
  /** A dependency (the job queue) is down; retry later. */
  unavailable: 503,
} as const;

export type ApiErrorCode = keyof typeof API_ERROR_STATUS;
export const API_ERROR_CODES = Object.keys(API_ERROR_STATUS) as [ApiErrorCode, ...ApiErrorCode[]];
export const ApiErrorCode = z.enum(API_ERROR_CODES);

/**
 * One problem with a request. Validation errors set `field` + `message`; a `source_owned` refusal sets
 * `field`, `owner` and `source_path` (FR-8.3).
 */
export const ApiIssue = z.object({
  field: z.string(),
  message: z.string().optional(),
  owner: z.string().optional(),
  source_path: z.string().optional(),
});
export type ApiIssue = z.infer<typeof ApiIssue>;

/** Body of every non-2xx response: `{ error, message, issues?, current? }`. */
export const ApiError = z.object({
  error: ApiErrorCode,
  message: z.string(),
  issues: z.array(ApiIssue).optional(),
  /** `version_conflict` only: the current record, so the caller can merge and retry. */
  current: z.unknown().optional(),
});
export type ApiError = z.infer<typeof ApiError>;
