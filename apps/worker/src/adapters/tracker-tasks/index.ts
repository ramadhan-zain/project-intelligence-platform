// What the Linear and Jira task adapters share (T-124, FR-13.1, FR-3.10; OQ-188): an issue of the tracker, already
// read into plain fields by its adapter, becomes a canonical task. Status: the issue's status name as
// `tasks.mapping.status` maps it (or as it names a canonical status), else the default of its kind (Linear's state
// type, Jira's status category). The name is kept as `original_status`. A `bug` label or issue type makes a bug.
import type { CanonicalTask, CanonicalTaskStatus as TaskStatus } from "@pip/contracts";
import { type CompiledStatusMapping, compileStatusMapping, mapStatus, StatusMappingError } from "@pip/domain";

/** An issue of a tracker in the fields a task takes. */
export interface TrackerIssue {
  /** `ENG-12`, `PROJ-7`: how Git activity names it. */
  key: string;
  title: string;
  description: string | null;
  /** The status as the tracker names it (`In Review`). */
  status: string;
  /** The status the kind of that status means, when the mapping names neither it nor a canonical status. */
  fallback: TaskStatus;
  priority: CanonicalTask["priority"];
  bug: boolean;
  assignee: string | null;
  labels: string[];
  parent: string | null;
  url: string;
  /** ISO 8601. */
  updated_at: string;
}

export interface TrackerDiagnostic {
  code: "invalid_mapping" | "invalid_task";
  severity: "error" | "warning";
  path: string;
  external_id?: string;
  message: string;
}

export interface TrackerResult {
  tasks: CanonicalTask[];
  diagnostics: TrackerDiagnostic[];
}

const MAX_LABELS = 30;

/** The task id pattern of a tracker whose keys start with `key` (Linear team, Jira project): `ENG-\d+`. */
export const trackerIdPattern = (key: string) => `${key.replace(/[^A-Za-z0-9_]/g, "")}-\\d+`;

export function trackerIssuesToTasks(
  sourceType: string,
  issues: readonly TrackerIssue[],
  status?: Readonly<Record<string, string>>,
): TrackerResult {
  const diagnostics: TrackerDiagnostic[] = [];
  let mapping: CompiledStatusMapping;
  try {
    mapping = compileStatusMapping(status);
  } catch (error) {
    if (!(error instanceof StatusMappingError)) throw error;
    diagnostics.push({
      code: "invalid_mapping",
      severity: "error",
      path: "tasks.mapping.status",
      message: error.message,
    });
    return { tasks: [], diagnostics };
  }
  const tasks: CanonicalTask[] = [];
  for (const issue of issues) {
    const title = issue.title.trim().slice(0, 500);
    if (!title) {
      diagnostics.push({
        code: "invalid_task",
        severity: "error",
        path: issue.url,
        external_id: issue.key,
        message: "the issue has no title",
      });
      continue;
    }
    const mapped = mapStatus(issue.status, mapping);
    const labels = [...new Set(issue.labels.map((l) => l.trim().slice(0, 50)).filter(Boolean))].slice(
      0,
      MAX_LABELS,
    );
    tasks.push({
      external_id: issue.key,
      title,
      description: issue.description ? issue.description.slice(0, 50_000) : null,
      status: mapped.warning ? issue.fallback : mapped.status,
      original_status: issue.status.slice(0, 200),
      priority: issue.priority ?? null,
      type: issue.bug || labels.some((l) => l.toLowerCase() === "bug") ? "bug" : "task",
      assignee: { external_id: issue.assignee ? issue.assignee.slice(0, 200) : null },
      labels,
      source: { type: sourceType, reference: issue.key, url: issue.url },
      relationships: { requirement_ids: [], parent_task_id: issue.parent },
      updated_at: issue.updated_at,
    });
  }
  return { tasks, diagnostics };
}
