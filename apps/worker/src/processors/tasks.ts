// Task events (T-051, FR-2.1, FR-2.14, FR-9.8, BR-004 – BR-006): the canonical task of a `task.*` payload is
// resolved field by field against the stored task, then written with its version row. Deletion: OQ-114.
// Assignee and parent: OQ-113. Field order: OQ-112.
import type { CanonicalTaskUpdate } from "@pip/contracts";
import {
  createTask,
  type FieldOrder,
  findSourceTask,
  notifyProjectChange,
  PLATFORM_SOURCE,
  type ProjectEvent,
  recordConflicts,
  type Task,
  type TaskPatch,
  type TenantTransaction,
  taskFieldOrders,
  updateTask,
} from "@pip/db";
import {
  type AuthorityTable,
  type CurrentRecord,
  type FieldState,
  type IncomingSource,
  resolveChange,
  type SourceType,
} from "@pip/domain";
import type { Outcome } from "./outcome.js";
import { linkTaskMentions } from "./task-links.js";

/** Canonical field (as the authority table names it) → task column. */
const FIELD_COLUMNS = {
  title: "title",
  description: "description",
  status: "status",
  original_status: "originalStatus",
  priority: "priority",
  type: "type",
  labels: "labels",
  assignee: "assigneeExternalId",
  parent_task_id: "parentExternalId",
} as const satisfies Record<string, keyof TaskPatch>;
type CanonicalField = keyof typeof FIELD_COLUMNS;

/**
 * The resolvable fields a payload carries, flattened: `assignee` → its external id, `parent_task_id` from
 * `relationships`. A key the payload leaves out is no change. `source` and `updated_at` are provenance, not
 * resolved: they follow the fields that apply.
 */
export function canonicalChanges(payload: CanonicalTaskUpdate): Partial<Record<CanonicalField, unknown>> {
  const changes: Partial<Record<CanonicalField, unknown>> = {};
  if (payload.title !== undefined) changes.title = payload.title;
  if (payload.description !== undefined) changes.description = payload.description;
  if (payload.status !== undefined) changes.status = payload.status;
  if (payload.original_status !== undefined) changes.original_status = payload.original_status;
  if (payload.priority !== undefined) changes.priority = payload.priority;
  if (payload.type !== undefined) changes.type = payload.type;
  if (payload.labels !== undefined) changes.labels = payload.labels;
  if (payload.assignee !== undefined) changes.assignee = payload.assignee?.external_id ?? null;
  if (payload.relationships?.parent_task_id !== undefined) {
    changes.parent_task_id = payload.relationships.parent_task_id;
  }
  return changes;
}

/** Where the task's provenance points after this payload (FR-2.14); empty when the payload has none. */
function provenance(payload: CanonicalTaskUpdate): TaskPatch {
  const patch: TaskPatch = {};
  if (payload.source) {
    patch.sourcePath = payload.source.path ?? null;
    patch.sourceReference = payload.source.reference;
    patch.sourceUrl = payload.source.url ?? null;
  }
  if (payload.updated_at) patch.sourceUpdatedAt = new Date(payload.updated_at);
  return patch;
}

function toPatch(apply: Record<string, unknown>): TaskPatch {
  const patch: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(apply)) {
    patch[FIELD_COLUMNS[field as CanonicalField]] = value;
  }
  return patch as TaskPatch;
}

function stamp(order: FieldOrder | null | undefined): FieldState["order"] {
  if (!order) return null;
  return { sequence: order.sequence, occurredAt: order.occurredAt.toISOString() };
}

/** The stored task as the resolver sees it: canonical field values, each with the order that set it. */
function currentRecord(task: Task, orders: Map<string, FieldOrder | null>): CurrentRecord {
  const fields: Record<string, FieldState> = {};
  for (const [field, column] of Object.entries(FIELD_COLUMNS)) {
    fields[field] = { value: task[column], order: stamp(orders.get(column)) };
  }
  const origin =
    task.integrationId === null
      ? { type: PLATFORM_SOURCE as SourceType, name: PLATFORM_SOURCE, integrationId: null }
      : { type: task.sourceType as SourceType, name: "", integrationId: task.integrationId };
  return { origin, fields };
}

function incomingSource(event: ProjectEvent): IncomingSource {
  return {
    type: event.sourceType as SourceType,
    name: event.sourceName,
    integrationId: event.integrationId,
  };
}

const order = (event: ProjectEvent) => ({
  sequence: event.sequence,
  occurredAt: event.occurredAt.toISOString(),
});

async function notifyTask(
  tx: TenantTransaction,
  event: ProjectEvent,
  task: Task,
  change: "created" | "updated" | "deleted",
) {
  await notifyProjectChange(tx, {
    type: "task.changed",
    entity_type: "task",
    entity_id: task.id,
    project_id: task.projectId,
    change,
    occurred_at: event.occurredAt.toISOString(),
  });
}

/**
 * Applies a `task.created` / `task.updated` / `task.deleted` event. `payload` is already checked against
 * its schema. A `task.created` for a task that exists is an update (a replay or a full sync).
 */
export async function processTaskEvent(
  tx: TenantTransaction,
  event: ProjectEvent,
  payload: CanonicalTaskUpdate,
  table: AuthorityTable,
): Promise<Outcome> {
  const deleting = event.eventType === "task.deleted";
  const task = await findSourceTask(tx, event.projectId, event.integrationId, event.entityExternalId);

  if (!task) {
    if (event.eventType !== "task.created") return { result: "skipped", reason: "unknown_task" };
    return createFromEvent(tx, event, payload, table);
  }

  // Deletion is a change of status to `cancelled`, resolved like any other (OQ-114): history stays.
  const changes = deleting ? { status: "cancelled" } : canonicalChanges(payload);
  const resolution = resolveChange({
    entityType: "task",
    source: incomingSource(event),
    order: order(event),
    changes,
    current: currentRecord(task, await taskFieldOrders(tx, task.id)),
    table,
  });

  await recordConflicts(
    tx,
    event,
    resolution.decisions
      .filter((d) => d.outcome === "conflict")
      .map((d) => ({
        entityId: task.id,
        field: d.field,
        reason: d.reason,
        owner: d.owner,
        incoming: d.incoming,
        current: d.current,
      })),
  );

  if (Object.keys(resolution.apply).length > 0) {
    const patch = { ...toPatch(resolution.apply), ...(deleting ? {} : provenance(payload)) };
    const updated = await updateTask(tx, task.id, patch, { eventId: event.id });
    if (updated && updated.version !== task.version) {
      await notifyTask(tx, event, updated, deleting ? "deleted" : "updated");
    }
  }
  return { result: resolution.result, reason: resolution.reason };
}

async function createFromEvent(
  tx: TenantTransaction,
  event: ProjectEvent,
  payload: CanonicalTaskUpdate,
  table: AuthorityTable,
): Promise<Outcome> {
  const resolution = resolveChange({
    entityType: "task",
    source: incomingSource(event),
    order: order(event),
    changes: canonicalChanges(payload),
    table,
  });
  // Every field of a new record comes from its source (OQ-089); `no_authority` would leave no task at all.
  if (resolution.result !== "applied") return { result: resolution.result, reason: resolution.reason };

  const values = toPatch(resolution.apply);
  const task = await createTask(
    tx,
    {
      ...values,
      ...provenance(payload),
      title: values.title ?? "",
      organizationId: event.organizationId,
      projectId: event.projectId,
      integrationId: event.integrationId,
      externalId: event.entityExternalId,
      sourceType: event.integrationId ? event.sourceType : PLATFORM_SOURCE,
    },
    { eventId: event.id },
  );
  await notifyTask(tx, event, task, "created");
  // Git activity may name the task before its source does (T-043).
  await linkTaskMentions(tx, task, event.occurredAt);
  return { result: "applied", reason: null };
}
