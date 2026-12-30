// `.project-sync.yaml` v1 (docs/fsd/adapter-contract.md §`.project-sync.yaml` v1; FR-3.3, OQ-016). Objects are
// strict: an unknown key is an issue at its path, so a typo is not silently ignored (OQ-110). Defaults are the
// consumer's (mode `hybrid`, every event type, activity on); the schema only validates. Parsing YAML is the
// caller's: this module takes the parsed value. The file is optional: adapters without it are valid (FR-3.4).
import { z } from "zod";
import { CanonicalTaskStatus, INTEGRATION_MODES } from "../enums.js";
import { EventType } from "../events/envelope.js";

/** Where an adapter reads tasks from. */
export const TASK_SOURCE_KINDS = ["markdown", "json", "github_issues", "linear", "jira", "none"] as const;
export const TaskSourceKind = z.enum(TASK_SOURCE_KINDS);
export type TaskSourceKind = z.infer<typeof TaskSourceKind>;

/** How a Markdown task's title and description are read. */
export const TASK_TITLE_MAPPINGS = ["heading", "line"] as const;
export const TASK_DESCRIPTION_MAPPINGS = ["body", "none"] as const;

const Name = z.string().trim().min(1).max(200);
/** A repository-relative path; documentation paths may be globs. */
const RepoPath = z.string().trim().min(1).max(1000);

const RegexSource = z
  .string()
  .min(1)
  .max(500)
  .refine((value) => {
    try {
      new RegExp(value);
      return true;
    } catch {
      return false;
    }
  }, "expected a valid regular expression");

const TaskMapping = z.strictObject({
  id_pattern: RegexSource.optional(),
  title: z.enum(TASK_TITLE_MAPPINGS).optional(),
  description: z.enum(TASK_DESCRIPTION_MAPPINGS).optional(),
  /** External status → canonical status; unknown external values become `todo` with a diagnostic warning. */
  status: z.record(z.string().min(1).max(200), CanonicalTaskStatus).optional(),
});

/** A Linear team key or a Jira project key: an uppercase letter, then letters, digits or `_` (OQ-188). */
export const TRACKER_KEY = /^[A-Z][A-Z0-9_]{0,19}$/;
const TrackerKey = z.string().trim().regex(TRACKER_KEY, "expected a key like ENG");

const TaskConfig = z
  .strictObject({
    source: TaskSourceKind.optional(),
    path: RepoPath.optional(),
    mapping: TaskMapping.optional(),
    /** `tasks.source: linear`: the team whose issues are the repository's tasks (OQ-188). */
    linear: z.strictObject({ team: TrackerKey }).optional(),
    /** `tasks.source: jira`: the project whose issues are the repository's tasks (OQ-188). */
    jira: z.strictObject({ project: TrackerKey }).optional(),
  })
  .superRefine((tasks, ctx) => {
    if ((tasks.source === "markdown" || tasks.source === "json") && tasks.path === undefined) {
      ctx.addIssue({ code: "custom", path: ["path"], message: `required when source is ${tasks.source}` });
    }
    if (tasks.source === "linear" && tasks.linear === undefined) {
      ctx.addIssue({ code: "custom", path: ["linear"], message: "required when source is linear" });
    }
    if (tasks.source === "jira" && tasks.jira === undefined) {
      ctx.addIssue({ code: "custom", path: ["jira"], message: "required when source is jira" });
    }
    if (tasks.source === "markdown" && tasks.mapping?.id_pattern === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["mapping", "id_pattern"],
        message: "required when source is markdown",
      });
    }
  });

export const ProjectSyncConfig = z.strictObject({
  version: z.literal(1),
  platform: z.strictObject({ project_id: Name, integration_id: Name }),
  repository: z.strictObject({ name: Name, default_branch: z.string().trim().min(1).max(255) }),
  synchronization: z
    .strictObject({
      mode: z.enum(INTEGRATION_MODES).optional(),
      events: z.array(EventType).min(1).optional(),
    })
    .optional(),
  tasks: TaskConfig.optional(),
  documentation: z
    .strictObject({
      sources: z
        .array(
          z.strictObject({
            path: RepoPath,
            /** A document category; an unknown one is kept as `custom` (FR-3.12, `normalizeDocumentCategory`). */
            type: z.string().trim().min(1).max(100).optional(),
          }),
        )
        .max(500)
        .optional(),
    })
    .optional(),
  decisions: z.strictObject({ path: RepoPath }).optional(),
  activity: z
    .strictObject({
      include_commits: z.boolean().optional(),
      include_pull_requests: z.boolean().optional(),
    })
    .optional(),
});
export type ProjectSyncConfig = z.infer<typeof ProjectSyncConfig>;

/** One problem in a config file: `path` like `tasks.mapping.status.pending` or `documentation.sources[1].path`. */
export interface ProjectSyncIssue {
  path: string;
  message: string;
}

/** Validates a parsed `.project-sync.yaml`; an unknown key is reported at its own path. */
export function parseProjectSyncConfig(
  value: unknown,
): { success: true; data: ProjectSyncConfig } | { success: false; issues: ProjectSyncIssue[] } {
  const result = ProjectSyncConfig.safeParse(value);
  if (result.success) return { success: true, data: result.data };
  const issues: ProjectSyncIssue[] = [];
  for (const issue of result.error.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys)
        issues.push({ path: formatPath([...issue.path, key]), message: "unknown key" });
    } else {
      issues.push({ path: formatPath(issue.path), message: issue.message });
    }
  }
  return { success: false, issues };
}

function formatPath(path: readonly PropertyKey[]): string {
  let out = "";
  for (const segment of path) {
    if (typeof segment === "number") out += `[${segment}]`;
    else out += out === "" ? String(segment) : `.${String(segment)}`;
  }
  return out;
}
