// The project's progress rule (T-018, T-117, OQ-006, OQ-108): read from `projects.settings.progress_rule`,
// defaulting to `task_count`, and evaluated by `computeProgress` from @pip/domain.
import {
  computeProgress,
  DEFAULT_PROGRESS_CONFIG,
  type ProgressConfig,
  type ProgressResult,
  type ProgressTask,
  type TaskPriority,
  type TaskStatus,
} from "@pip/domain";

/** Display names of the rules, next to each figure (OQ-006). */
export const RULE_NAMES: Record<ProgressConfig["rule"], string> = {
  task_count: "Task count",
  priority_weighted: "Priority-weighted",
};

/** The stored rule, else the default. Stored values passed the contract when they were set. */
export function progressConfig(settings: Record<string, unknown>): ProgressConfig {
  const stored = settings.progress_rule as ProgressConfig | undefined;
  return stored?.rule ? stored : DEFAULT_PROGRESS_CONFIG;
}

/** Progress from per-status-and-priority counts, as the project list carries them. */
export function progressFromCounts(
  counts: readonly { status: string; priority: string | null; n: number }[],
  config: ProgressConfig,
): ProgressResult {
  const tasks: ProgressTask[] = [];
  for (const c of counts) {
    for (let i = 0; i < c.n; i += 1) {
      tasks.push({ status: c.status as TaskStatus, priority: c.priority as TaskPriority | null });
    }
  }
  return computeProgress(tasks, config);
}

/** `progress` of the project body: the figure and the rule's name, or null when nothing is left to count. */
export function projectProgress(project: {
  settings: Record<string, unknown>;
  progressCounts: readonly { status: string; priority: string | null; n: number }[];
}): { value: number; rule_name: string } | null {
  const config = progressConfig(project.settings);
  const result = progressFromCounts(project.progressCounts, config);
  return result.value === null ? null : { value: result.value, rule_name: RULE_NAMES[config.rule] };
}
