// Task rules the API applies on top of the data layer (T-034): which fields the caller may change (source
// ownership, FR-8.3, and permission), the body mapping, and the checks a write makes first (OQ-035, OQ-093,
// OQ-094). Ownership comes from the authority table (T-016) with the integration's overrides (OQ-090).
import {
  type ApiIssue,
  TASK_EDITABLE_FIELDS,
  type Task as TaskBody,
  type TaskComment as TaskCommentBody,
  type TaskDetail as TaskDetailBody,
  type TaskEditableField,
  type TaskLink as TaskLinkBody,
  type TaskVersion as TaskVersionBody,
} from "@pip/contracts";
import {
  getTaskDependencies,
  getTaskView,
  getUserStanding,
  milestoneInProject,
  notifyProjectChange,
  type TaskComment,
  type TaskLink,
  type TaskVersionEntry,
  type TaskView,
  type TenantTransaction,
} from "@pip/db";
import {
  type Actor,
  AuthorityConfigError,
  type AuthorityTable,
  can,
  DEFAULT_AUTHORITY,
  isOwner,
  type MembershipStatus,
  type OrganizationRole,
  type OwnerRule,
  ownerOf,
  type ProjectRole,
  type Resource,
  type SourceRef,
  withOverrides,
} from "@pip/domain";
import { HttpError } from "../errors.js";

/** A person writing through the REST API or the web app is the platform as a source. */
const PLATFORM_SOURCE: SourceRef = { type: "platform", name: "platform" };

/** API field → field of the canonical task payload the authority table names (adapter-contract.md). */
const AUTHORITY_FIELD: Record<TaskEditableField, string> = {
  title: "title",
  description: "description",
  type: "type",
  status: "status",
  priority: "priority",
  labels: "labels",
  assignee_id: "assignee",
  milestone_id: "milestone_id",
  start_date: "start_date",
  due_date: "due_date",
};

/** The source a task came from, and the authority table that applies to it. */
function ownership(view: TaskView): { origin: SourceRef; table: AuthorityTable } {
  if (!view.integration) return { origin: PLATFORM_SOURCE, table: DEFAULT_AUTHORITY };
  const origin: SourceRef = {
    type: "repository_adapter",
    name: view.integration.adapterType,
    integrationId: view.integration.id,
  };
  const overrides = (view.integration.configuration as { authority?: unknown } | null)?.authority;
  try {
    return { origin, table: withOverrides(DEFAULT_AUTHORITY, overrides) };
  } catch (err) {
    // Broken overrides: no rule, so nothing is editable until the integration is fixed (fail closed).
    if (err instanceof AuthorityConfigError) return { origin, table: {} };
    throw err;
  }
}

/** Fields the platform owns on this task, whatever the caller's permission. */
function platformOwnedFields(view: TaskView): Set<TaskEditableField> {
  const { origin, table } = ownership(view);
  return new Set(
    TASK_EDITABLE_FIELDS.filter((field) => {
      const rule = ownerOf("task", AUTHORITY_FIELD[field], table);
      return rule !== null && isOwner(rule, PLATFORM_SOURCE, origin);
    }),
  );
}

/** `editable_fields`: platform-owned fields, when the caller may write tasks. */
export function editableFields(view: TaskView, canWrite: boolean): TaskEditableField[] {
  if (!canWrite) return [];
  const owned = platformOwnedFields(view);
  return TASK_EDITABLE_FIELDS.filter((f) => owned.has(f));
}

function ownerName(rule: OwnerRule | null, view: TaskView): string {
  if (rule === null) return "unknown";
  if (rule === "origin") return view.integration ? view.integration.adapterType : "platform";
  return rule;
}

/** The task's current value of an editable field, as the API writes it. */
function currentValue(view: TaskView, field: TaskEditableField): unknown {
  const t = view.task;
  const values: Record<TaskEditableField, unknown> = {
    title: t.title,
    description: t.description,
    type: t.type,
    status: t.status,
    priority: t.priority,
    labels: t.labels,
    assignee_id: t.assigneeId,
    milestone_id: t.milestoneId,
    start_date: t.startDate,
    due_date: t.dueDate,
  };
  return values[field];
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Refuses, with `422 source_owned`, a change to any field the task's source owns (FR-8.3). */
export function assertNotSourceOwned(view: TaskView, patch: Partial<Record<TaskEditableField, unknown>>) {
  const owned = platformOwnedFields(view);
  const { table } = ownership(view);
  const issues: ApiIssue[] = [];
  for (const field of TASK_EDITABLE_FIELDS) {
    const value = patch[field];
    if (value === undefined || owned.has(field) || sameValue(value, currentValue(view, field))) continue;
    const rule = ownerOf("task", AUTHORITY_FIELD[field], table);
    issues.push({
      field: `body.${field}`,
      owner: ownerName(rule, view),
      ...(view.task.sourcePath ? { source_path: view.task.sourcePath } : {}),
    });
  }
  if (issues.length > 0) {
    const names = issues.map((i) => i.field.slice("body.".length)).join(", ");
    throw new HttpError("source_owned", `Owned by the task's source, change it there: ${names}`, { issues });
  }
}

/** Refuses dates out of order on a platform-native task (OQ-035); a source's own dates are kept as they are. */
export function assertDatesInOrder(view: TaskView | null, startDate: string | null, dueDate: string | null) {
  if (view?.integration) return;
  if (startDate && dueDate && dueDate < startDate) {
    throw new HttpError("validation_failed", "Invalid body", {
      issues: [{ field: "body.due_date", message: "due_date is before start_date" }],
    });
  }
}

/** The assignee is an active organization member who may read the project (OQ-093). */
export async function assertAssignable(
  tx: TenantTransaction,
  userId: string,
  resource: Resource & { projectId: string },
): Promise<void> {
  const standing = await getUserStanding(tx, userId, resource.projectId);
  const actor: Actor | null = standing && {
    userId,
    organizations: [
      {
        organizationId: resource.organizationId,
        role: standing.role as OrganizationRole,
        status: standing.status as MembershipStatus,
      },
    ],
    projects: standing.projectRole
      ? [{ projectId: resource.projectId, role: standing.projectRole as ProjectRole }]
      : [],
    shares: [],
  };
  if (!actor || !can(actor, "project.read", resource)) {
    throw new HttpError("validation_failed", "Invalid body", {
      issues: [{ field: "body.assignee_id", message: "Not a member who may read the project" }],
    });
  }
}

/** The milestone belongs to the task's project. */
export async function assertMilestone(tx: TenantTransaction, milestoneId: string, projectId: string) {
  if (!(await milestoneInProject(tx, milestoneId, projectId))) {
    throw new HttpError("validation_failed", "Invalid body", {
      issues: [{ field: "body.milestone_id", message: "Not a milestone of the project" }],
    });
  }
}

/** Queues `task.changed` for the task, sent when the transaction commits (OQ-081). */
export function notifyTaskChanged(
  tx: TenantTransaction,
  task: { id: string; projectId: string },
  change: "created" | "updated",
) {
  return notifyProjectChange(tx, {
    type: "task.changed",
    entity_type: "task",
    entity_id: task.id,
    project_id: task.projectId,
    change,
    occurred_at: new Date().toISOString(),
  });
}

const iso = (d: Date | null) => d?.toISOString() ?? null;

/** Accepting an agent's work is a person's act (BR-012): an API token, an agent's credential, may not. */
export function assertPerson(principal: { type: string }): void {
  if (principal.type === "api_token") {
    throw new HttpError("forbidden", "A person accepts agent-generated work: sign in to accept it");
  }
}

/** The agent mark of a write (BR-012, OQ-050); null when no agent wrote it. */
export function agentMark(changedAt: Date | null, acceptedAt: Date | null, acceptedBy: string | null) {
  return changedAt
    ? { changed_at: changedAt.toISOString(), accepted_at: iso(acceptedAt), accepted_by: acceptedBy }
    : null;
}

export function toTaskBody(view: TaskView, canWrite: boolean): TaskBody {
  const t = view.task;
  return {
    id: t.id,
    project_id: t.projectId,
    external_id: t.externalId,
    title: t.title,
    description: t.description,
    type: t.type as TaskBody["type"],
    status: t.status as TaskBody["status"],
    original_status: t.originalStatus,
    priority: t.priority as TaskBody["priority"],
    labels: t.labels,
    assignee: view.assignee,
    milestone: view.milestone,
    start_date: t.startDate,
    due_date: t.dueDate,
    source: {
      type: view.integration ? view.integration.adapterType : "platform",
      integration_id: t.integrationId,
      repository: view.repository && {
        id: view.repository.id,
        name: view.repository.externalId.slice(view.repository.externalId.lastIndexOf("/") + 1),
      },
      path: t.sourcePath,
      reference: t.sourceReference,
      url: t.sourceUrl,
      version: t.sourceVersion,
      updated_at: iso(t.sourceUpdatedAt),
    },
    is_blocked: t.status === "blocked" || view.openBlockers > 0,
    blocked_by_count: view.openBlockers,
    comment_count: view.commentCount,
    editable_fields: editableFields(view, canWrite),
    agent: agentMark(t.agentChangedAt, t.acceptedAt, t.acceptedBy),
    version: t.version,
    created_at: t.createdAt.toISOString(),
    updated_at: t.updatedAt.toISOString(),
  };
}

const toLinkBody = (l: TaskLink): TaskLinkBody => ({
  id: l.id,
  title: l.title,
  status: l.status as TaskLinkBody["status"],
  external_id: l.externalId,
});

/** Who owns each editable field, and why each source-owned one is locked (R-12). */
function ownershipBody(view: TaskView) {
  const owned = platformOwnedFields(view);
  const { table } = ownership(view);
  const fieldOwnership: Partial<Record<TaskEditableField, "source" | "platform">> = {};
  const lockReason: Partial<Record<TaskEditableField, string>> = {};
  for (const field of TASK_EDITABLE_FIELDS) {
    fieldOwnership[field] = owned.has(field) ? "platform" : "source";
    if (owned.has(field)) continue;
    const owner = ownerName(ownerOf("task", AUTHORITY_FIELD[field], table), view);
    lockReason[field] = view.task.sourcePath
      ? `Owned by ${owner} · edit in ${view.task.sourcePath}`
      : `Owned by ${owner}`;
  }
  return {
    field_ownership: fieldOwnership as Record<TaskEditableField, "source" | "platform">,
    lock_reason: lockReason as Record<TaskEditableField, string>,
  };
}

/** The task with ownership and dependencies, read in `tx`; null when it is not in the organization. */
export async function readTaskDetail(
  tx: TenantTransaction,
  taskId: string,
  canWrite: boolean,
): Promise<TaskDetailBody | null> {
  const view = await getTaskView(tx, taskId);
  if (!view) return null;
  const { blockedBy, blocks } = await getTaskDependencies(tx, taskId);
  return {
    ...toTaskBody(view, canWrite),
    ...ownershipBody(view),
    dependencies: { blocking: blocks.map(toLinkBody), blocked_by: blockedBy.map(toLinkBody) },
  };
}

/** `assigneeId` → `assignee_id`: snapshot keys are the data layer's field names. */
const snake = (field: string) => field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

export function toVersionBody(entry: TaskVersionEntry): TaskVersionBody {
  const changes: TaskVersionBody["changes"] = entry.changedFields.map((field) => ({
    field: snake(field),
    before: entry.previous?.[field] ?? null,
    after: entry.snapshot[field] ?? null,
  }));
  return {
    version: entry.version,
    status: entry.status as TaskVersionBody["status"],
    changed_fields: entry.changedFields.map(snake),
    changes,
    actor: entry.changedBy
      ? { type: entry.via === "agent" ? "agent" : "user", id: entry.changedBy.id, name: entry.changedBy.name }
      : { type: "system", id: null, name: null },
    created_at: entry.createdAt.toISOString(),
  };
}

export const toCommentBody = (c: TaskComment): TaskCommentBody => ({
  id: c.id,
  author: c.author,
  body: c.body,
  agent: c.createdVia === "agent" ? agentMark(c.createdAt, c.acceptedAt, c.acceptedBy) : null,
  created_at: c.createdAt.toISOString(),
});
