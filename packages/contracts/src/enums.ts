import { z } from "zod";

/** Canonical task statuses (FR-3.10, source §4.6). */
export const CANONICAL_TASK_STATUSES = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "blocked",
  "done",
  "cancelled",
] as const;
export const CanonicalTaskStatus = z.enum(CANONICAL_TASK_STATUSES);
export type CanonicalTaskStatus = z.infer<typeof CanonicalTaskStatus>;

/** Document categories (FR-3.12, source §4.7). Unknown categories become `custom`. */
export const DOCUMENT_CATEGORIES = [
  "overview",
  "architecture",
  "requirements",
  "specification",
  "agent_instructions",
  "technical_decision",
  "development_notes",
  "deployment",
  "testing",
  "release_notes",
  "custom",
] as const;
export const DocumentCategory = z.enum(DOCUMENT_CATEGORIES);
export type DocumentCategory = z.infer<typeof DocumentCategory>;

/** Document formats and visibilities of the canonical document (adapter-contract.md, OQ-045). */
export const DOCUMENT_FORMATS = ["markdown", "json", "text"] as const;
export const DocumentFormat = z.enum(DOCUMENT_FORMATS);
export type DocumentFormat = z.infer<typeof DocumentFormat>;

/** `private` = creator only, enforced by the API (OQ-045). */
export const DOCUMENT_VISIBILITIES = ["organization", "project", "shared", "private"] as const;
export const DocumentVisibility = z.enum(DOCUMENT_VISIBILITIES);
export type DocumentVisibility = z.infer<typeof DocumentVisibility>;

/** How a document came to exist (FR-11.1, OQ-045); `generated` and `agent` are derived, never authoritative (BR-003). */
export const DOCUMENT_ORIGINS = [
  "repository",
  "external_service",
  "platform",
  "upload",
  "generated",
  "agent",
] as const;
export const DocumentOrigin = z.enum(DOCUMENT_ORIGINS);
export type DocumentOrigin = z.infer<typeof DocumentOrigin>;

/** Organization roles (OQ-007). */
export const ORGANIZATION_ROLES = ["owner", "admin", "member"] as const;
export const OrganizationRole = z.enum(ORGANIZATION_ROLES);
export type OrganizationRole = z.infer<typeof OrganizationRole>;

/** Membership states (OQ-042); `invited` and `suspended` grant nothing (OQ-051). */
export const MEMBERSHIP_STATUSES = ["invited", "active", "suspended"] as const;
export const MembershipStatus = z.enum(MEMBERSHIP_STATUSES);
export type MembershipStatus = z.infer<typeof MembershipStatus>;

/** Project statuses (FR-1.3, OQ-042); `archived` takes the place of deleting a project (OQ-071). */
export const PROJECT_STATUSES = ["planned", "active", "on_hold", "completed", "archived"] as const;
export const ProjectStatus = z.enum(PROJECT_STATUSES);
export type ProjectStatus = z.infer<typeof ProjectStatus>;

/** Who reads a project: every active member of its organization, or its project members only (OQ-051). */
export const PROJECT_VISIBILITIES = ["organization", "members"] as const;
export const ProjectVisibility = z.enum(PROJECT_VISIBILITIES);
export type ProjectVisibility = z.infer<typeof ProjectVisibility>;

/** Project roles (OQ-007); `client` comes only from a project share, never from these routes (OQ-072). */
export const PROJECT_ROLES = ["manager", "developer", "designer", "qa", "viewer", "client"] as const;
export const ProjectRole = z.enum(PROJECT_ROLES);
export type ProjectRole = z.infer<typeof ProjectRole>;

/** Invitation states (T-119). A pending invitation past its expiry reads as `expired` (OQ-061). */
export const INVITATION_STATUSES = ["pending", "accepted", "declined", "revoked", "expired"] as const;
export const InvitationStatus = z.enum(INVITATION_STATUSES);
export type InvitationStatus = z.infer<typeof InvitationStatus>;

/** Git providers a repository can be registered from (FR-1.6, OQ-042). */
/** Git providers behind the provider boundary (FR-4.10): GitHub (T-040), GitLab (T-095). */
export const REPOSITORY_PROVIDERS = ["github", "gitlab"] as const;
export const RepositoryProvider = z.enum(REPOSITORY_PROVIDERS);
export type RepositoryProvider = z.infer<typeof RepositoryProvider>;

/** Repository and integration states (OQ-042); set by synchronization, never by clients (FR-1.6). */
export const INTEGRATION_STATUSES = ["pending", "active", "paused", "error"] as const;
export const IntegrationStatus = z.enum(INTEGRATION_STATUSES);
export type IntegrationStatus = z.infer<typeof IntegrationStatus>;

/** Integration modes (FR-3.6–FR-3.8). Hybrid is the default. */
export const INTEGRATION_MODES = ["push", "pull", "hybrid"] as const;
export const IntegrationMode = z.enum(INTEGRATION_MODES).default("hybrid");
export type IntegrationMode = z.infer<typeof IntegrationMode>;

/** What started a sync run (OQ-130, OQ-132, OQ-139): the first read of a repository, a full resync, or an
 * incremental sync after a push or on the consistency schedule. */
export const SYNC_RUN_KINDS = ["initial", "full", "incremental"] as const;
export const SyncRunKind = z.enum(SYNC_RUN_KINDS);
export type SyncRunKind = z.infer<typeof SyncRunKind>;

/** How a sync run ended (OQ-132). */
export const SYNC_RUN_RESULTS = ["succeeded", "failed"] as const;
export const SyncRunResult = z.enum(SYNC_RUN_RESULTS);
export type SyncRunResult = z.infer<typeof SyncRunResult>;

/** Integration health (FR-3.19, OQ-133), derived from its status and latest run. */
export const INTEGRATION_HEALTH = ["ok", "degraded", "down"] as const;
export const IntegrationHealth = z.enum(INTEGRATION_HEALTH);
export type IntegrationHealth = z.infer<typeof IntegrationHealth>;

/** Why an integration is not `ok` (OQ-133). */
export const INTEGRATION_HEALTH_REASONS = [
  "integration_error",
  "last_run_failed",
  "diagnostic_errors",
  "never_synced",
  "stale",
] as const;
export const IntegrationHealthReason = z.enum(INTEGRATION_HEALTH_REASONS);
export type IntegrationHealthReason = z.infer<typeof IntegrationHealthReason>;

/** Who an audit entry names as its actor (OQ-044). */
export const AUDIT_ACTOR_TYPES = ["user", "agent", "system"] as const;
export const AuditActorType = z.enum(AUDIT_ACTOR_TYPES);
export type AuditActorType = z.infer<typeof AuditActorType>;

/**
 * Audited actions, `<target>.<verb>` (FR-10.5, OQ-030, OQ-080). The task that adds a sensitive write adds its
 * action here, and a test asserting its audit row.
 */
export const AUDIT_ACTIONS = [
  "organization.created",
  "member.role_changed",
  "member.suspended",
  "member.reactivated",
  "member.removed",
  "invitation.created",
  "invitation.resent",
  "invitation.revoked",
  "invitation.accepted",
  "project.created",
  "project.updated",
  "project_member.added",
  "project_member.role_changed",
  "project_member.removed",
  "repository.registered",
  "repository.updated",
  "repository.removed",
  "integration_secret.set",
  "integration_secret.rotated",
  "integration_token.created",
  "integration_token.revoked",
  "api_token.created",
  "api_token.revoked",
  "document.restored",
  "document.deleted",
  "sync_conflict.resolved",
  "integration.sync_requested",
  "integration.created",
  "integration.deleted",
  // Agent writes (T-064, OQ-146): recorded with actor type `agent`.
  "task.status_updated",
  "task_comment.created",
  "document.created",
  "progress.published",
  "implementation_summary.submitted",
  // A person accepts an agent's write (R-17, OQ-050).
  "task.accepted",
  "task_comment.accepted",
  "document.accepted",
  // Requirement approval decisions (T-080, OQ-030, OQ-154).
  "requirement.approved",
  "requirement.rejected",
  // Change requests and approvals (T-081, OQ-030, OQ-080, OQ-177): a client's are audited in the project's
  // organization (OQ-178).
  "change_request.created",
  "change_request.submitted",
  "change_request.approved",
  "change_request.rejected",
  "change_request.withdrawn",
  "approval.requested",
  "approval.approved",
  "approval.rejected",
  "approval.withdrawn",
  // Design reference decisions (T-083, OQ-030, OQ-157).
  "design_reference.approved",
  "design_reference.rejected",
  // Project shares (T-082, OQ-030, OQ-080).
  "project_share.created",
  "project_share.changed",
  "project_share.revoked",
  "documentation_source.created",
  "documentation_source.removed",
  // Linear and Jira credentials of a project (T-124, OQ-188); never with the token.
  "task_tracker.set",
  "task_tracker.rotated",
  "task_tracker.removed",
  // Their webhook signing secrets (T-128, OQ-189); never with the secret.
  "task_tracker.webhook_set",
  "task_tracker.webhook_removed",
] as const;
export const AuditAction = z.enum(AUDIT_ACTIONS);

/** What a user is notified about (FR-12.1, OQ-170). */
export const NOTIFICATION_KINDS = [
  "task_assigned",
  "task_completed",
  "task_blocked",
  "pull_request_merged",
  "qa_failed",
  "requirement_changed",
  "approval_pending",
  "milestone_changed",
] as const;
export const NotificationKind = z.enum(NOTIFICATION_KINDS);
export type NotificationKind = z.infer<typeof NotificationKind>;
export type AuditAction = z.infer<typeof AuditAction>;

/** Maps any category string to a known one; unknown values become `custom` (FR-3.12). */
export function toDocumentCategory(value: string): DocumentCategory {
  const parsed = DocumentCategory.safeParse(value);
  return parsed.success ? parsed.data : "custom";
}
