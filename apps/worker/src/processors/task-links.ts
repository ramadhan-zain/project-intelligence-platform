// Task association (T-043, FR-4.6, BR-017, OQ-101, OQ-145): a branch is linked to the tasks its name names, a
// commit to those of its message, a pull request to those of its head branch, title and description. The ids are
// found with each task-source integration's id pattern and resolved to the project's tasks of that integration.
// Precedence, re-extraction and manual suppression are the domain's `mergeTaskLinks`: adapter and manual links
// are never touched here, and a removed link is never re-created by a naming convention. A task that arrives after
// the Git activity naming it is linked when it is created. No step calls an LLM (NFR-3).
import {
  type GitItemKind,
  gitItemsMentioning,
  gitItemTexts,
  itemTaskLinks,
  notifyProjectChange,
  projectTaskIdPatterns,
  resolveTaskRefs,
  type TenantTransaction,
  writeItemTaskLinks,
} from "@pip/db";
import {
  type CompiledPattern,
  compilePatterns,
  extractTaskLinks,
  type LinkSource,
  mergeTaskLinks,
  TaskLinkConfigError,
  type TaskLinkRef,
} from "@pip/domain";

/** Links are merged per resolved task, so the domain's key is the task id under one placeholder integration. */
const RESOLVED = "task";

/** The project's id patterns that compile; a bad pattern links nothing rather than stopping the event. */
async function projectPatterns(tx: TenantTransaction, projectId: string): Promise<CompiledPattern[]> {
  const out: CompiledPattern[] = [];
  for (const pattern of await projectTaskIdPatterns(tx, projectId)) {
    try {
      out.push(...compilePatterns([pattern]));
    } catch (err) {
      if (!(err instanceof TaskLinkConfigError)) throw err;
    }
  }
  return out;
}

/**
 * Re-extracts the convention links of one item and stores the merged set (OQ-101). Each task whose link changed
 * is announced as `task.changed`. Returns those tasks.
 */
export async function linkGitItem(
  tx: TenantTransaction,
  kind: GitItemKind,
  itemId: string,
  occurredAt: Date = new Date(),
): Promise<string[]> {
  const item = await gitItemTexts(tx, kind, itemId);
  if (!item) return [];
  const patterns = await projectPatterns(tx, item.projectId);
  const found = patterns.length === 0 ? [] : extractTaskLinks(item.texts, patterns);
  const tasks = await resolveTaskRefs(
    tx,
    item.projectId,
    found.map((l) => ({ integrationId: l.integrationId, externalId: l.taskExternalId })),
  );
  const extracted: TaskLinkRef[] = found.flatMap((l) => {
    const taskId = tasks.get(`${l.integrationId}\n${l.taskExternalId}`);
    return taskId ? [{ integrationId: RESOLVED, taskExternalId: taskId, source: l.source }] : [];
  });
  const existing: TaskLinkRef[] = (await itemTaskLinks(tx, kind, itemId)).map((l) => ({
    integrationId: RESOLVED,
    taskExternalId: l.taskId,
    source: l.source as LinkSource,
    ...(l.suppressed ? { suppressed: true } : {}),
  }));
  const merged = mergeTaskLinks(existing, extracted);
  const changed = await writeItemTaskLinks(
    tx,
    kind,
    item,
    merged.map((l) => ({ taskId: l.taskExternalId, source: l.source, suppressed: l.suppressed === true })),
  );
  for (const taskId of new Set(changed)) {
    await notifyProjectChange(tx, {
      type: "task.changed",
      entity_type: "task",
      entity_id: taskId,
      project_id: item.projectId,
      change: "updated",
      occurred_at: occurredAt.toISOString(),
    });
  }
  return changed;
}

/** Links a newly created source task to the Git activity already stored that names it. */
export async function linkTaskMentions(
  tx: TenantTransaction,
  task: { projectId: string; integrationId: string | null; externalId: string | null },
  occurredAt?: Date,
): Promise<void> {
  if (!task.integrationId || !task.externalId) return;
  for (const item of await gitItemsMentioning(tx, task.projectId, task.externalId)) {
    await linkGitItem(tx, item.kind, item.id, occurredAt);
  }
}
