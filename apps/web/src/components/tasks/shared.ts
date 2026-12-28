// Shared bits of the task board (S-08) and task detail (S-09): status order and labels, the URL filters both views
// keep (screens.md §1: "filters, sort and view live in the query string"), and the lock reason of a source-owned
// status (FR-8.3, screens.md §2).
import {
  CANONICAL_TASK_STATUSES,
  type CanonicalTaskStatus,
  type ListTasksQuery,
  TASK_PRIORITIES,
  TASK_TYPES,
  type Task,
  type TaskPriority,
  type TaskType,
} from "@pip/contracts";

export { CANONICAL_TASK_STATUSES as STATUSES, TASK_PRIORITIES as PRIORITIES, TASK_TYPES as TYPES };

export const label = (value: string) => value.replaceAll("_", " ");

export const taskKey = (projectId: string, taskId: string) => ["project", projectId, "task", taskId] as const;

/** The repository a synchronized task comes from, or `Platform`. */
export function sourceName(task: Pick<Task, "source">): string {
  return task.source.repository?.name ?? (task.source.type === "platform" ? "Platform" : task.source.type);
}

export const isSourceTask = (task: Pick<Task, "source">) => task.source.type !== "platform";

/** Why the caller may not move this task's status, or null when they may (drag, inline edit). */
export function statusLock(task: Pick<Task, "editable_fields" | "source">, canWrite: boolean): string | null {
  if (task.editable_fields.includes("status")) return null;
  if (!canWrite) return "Your project role does not allow changing tasks";
  const where = task.source.path ? ` Change it in ${task.source.path}.` : "";
  return `Status is owned by ${sourceName(task)}.${where}`;
}

/** The board's filters as they stand in the query string. */
export interface BoardFilters {
  q: string;
  status: CanonicalTaskStatus[];
  assignee: string[];
  source: string[];
  milestone: string[];
  priority: TaskPriority[];
  label: string[];
  type: TaskType[];
  blocked: boolean;
  /** Only agent changes not yet accepted (BR-012). */
  agent: boolean;
}

export function readFilters(search: URLSearchParams): BoardFilters {
  const pick = <T extends string>(name: string, allowed?: readonly T[]) =>
    search.getAll(name).filter((v): v is T => !allowed || (allowed as readonly string[]).includes(v));
  return {
    q: search.get("q") ?? "",
    status: pick("status", CANONICAL_TASK_STATUSES),
    assignee: pick("assignee"),
    source: pick("source"),
    milestone: pick("milestone"),
    priority: pick("priority", TASK_PRIORITIES),
    label: pick("label"),
    type: pick("type", TASK_TYPES),
    blocked: search.get("blocked") === "true",
    agent: search.get("agent") === "true",
  };
}

const some = <T>(values: T[]) => (values.length > 0 ? values : undefined);

/** The filters as `GET /api/projects/:projectId/tasks` takes them; `status` only where the view filters by it. */
export function filterQuery(f: BoardFilters, withStatus: boolean): Partial<ListTasksQuery> {
  return {
    q: f.q.trim() || undefined,
    status: withStatus ? some(f.status) : undefined,
    assignee: some(f.assignee) as ListTasksQuery["assignee"],
    source: some(f.source) as ListTasksQuery["source"],
    milestone_id: some(f.milestone),
    priority: some(f.priority),
    label: some(f.label),
    type: some(f.type),
    blocked: f.blocked ? "true" : undefined,
    agent: f.agent ? "true" : undefined,
  };
}

export const hasFilters = (f: BoardFilters) =>
  Boolean(f.q.trim()) ||
  f.blocked ||
  f.agent ||
  [f.status, f.assignee, f.source, f.milestone, f.priority, f.label, f.type].some((v) => v.length > 0);

const dateFormat = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric" });
/** `YYYY-MM-DD` → "20 Dec 2026". */
export const formatDate = (day: string | null) =>
  day ? dateFormat.format(new Date(`${day}T00:00:00Z`)) : "—";
