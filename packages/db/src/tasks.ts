import { isDeepStrictEqual } from "node:util";
import { eq } from "drizzle-orm";
import { tasks, taskVersions } from "./schema/tasks.js";
import type { TenantTransaction } from "./tenant.js";

export type Task = typeof tasks.$inferSelect;
export type NewTask = Omit<typeof tasks.$inferInsert, "version" | "createdAt" | "updatedAt">;

/** Fields an update may change; identity (project, integration, external id) is fixed at creation. */
const VERSIONED_FIELDS = [
  "title",
  "description",
  "type",
  "status",
  "originalStatus",
  "priority",
  "labels",
  "assigneeId",
  "milestoneId",
  "startDate",
  "dueDate",
  "sourcePath",
  "sourceReference",
  "sourceUrl",
  "sourceVersion",
  "sourceUpdatedAt",
] as const satisfies readonly (keyof Task)[];
type VersionedField = (typeof VERSIONED_FIELDS)[number];
export type TaskPatch = Partial<Pick<Task, VersionedField>>;

/** Inserts a task and its version 1. */
export async function createTask(tx: TenantTransaction, values: NewTask): Promise<Task> {
  const [task] = await tx
    .insert(tasks)
    .values({ ...values, version: 1 })
    .returning();
  if (!task) throw new Error("task insert returned no row");
  await writeVersion(
    tx,
    task,
    VERSIONED_FIELDS.filter((f) => !isEmpty(task[f])),
  );
  return task;
}

/**
 * Applies `patch` and writes the next `task_versions` row in the same transaction (FR-5.5). The row lock
 * serializes concurrent updates. A patch that changes nothing writes nothing. Returns null when the task
 * does not exist in the current organization.
 */
export async function updateTask(
  tx: TenantTransaction,
  taskId: string,
  patch: TaskPatch,
): Promise<Task | null> {
  const [current] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).for("update");
  if (!current) return null;

  const changed = VERSIONED_FIELDS.filter(
    (f) => patch[f] !== undefined && !isDeepStrictEqual(patch[f], current[f]),
  );
  if (changed.length === 0) return current;

  const changes = Object.fromEntries(changed.map((f) => [f, patch[f]])) as TaskPatch;
  const [updated] = await tx
    .update(tasks)
    .set({ ...changes, version: current.version + 1 })
    .where(eq(tasks.id, taskId))
    .returning();
  if (!updated) throw new Error("task update returned no row");
  await writeVersion(tx, updated, changed);
  return updated;
}

async function writeVersion(
  tx: TenantTransaction,
  task: Task,
  changedFields: VersionedField[],
): Promise<void> {
  await tx.insert(taskVersions).values({
    organizationId: task.organizationId,
    projectId: task.projectId,
    taskId: task.id,
    version: task.version,
    status: task.status,
    changedFields,
    snapshot: Object.fromEntries(VERSIONED_FIELDS.map((f) => [f, task[f]])),
  });
}

function isEmpty(value: unknown): boolean {
  return value === null || (Array.isArray(value) && value.length === 0);
}
