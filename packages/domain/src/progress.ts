// Progress rules (T-018): FR-6.7, BR-016, AC-13. Default rule and weights: OQ-006, OQ-096.
// A figure always comes with the rule that produced it and the inputs it used, so a screen can explain it.
// Inputs are task statuses and priorities only: never commits, lines or any other Git activity (BR-008).

/** Canonical task statuses (FR-3.10); the same values as `CANONICAL_TASK_STATUSES` in `@pip/contracts`. */
export const TASK_STATUSES = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "blocked",
  "done",
  "cancelled",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Task priorities; the same values as `TASK_PRIORITIES` in `@pip/contracts`. */
export const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

/** Statuses after which a task no longer needs work. */
export const FINISHED_STATUSES: ReadonlySet<TaskStatus> = new Set(["done", "cancelled"]);

export const PROGRESS_RULES = ["task_count", "priority_weighted"] as const;
export type ProgressRuleName = (typeof PROGRESS_RULES)[number];

/** Weight per priority; `none` is a task without priority (OQ-096). */
export type PriorityWeights = Readonly<Record<TaskPriority | "none", number>>;
export const DEFAULT_PRIORITY_WEIGHTS: PriorityWeights = { low: 1, medium: 2, high: 3, urgent: 5, none: 2 };

/** A project's progress rule (OQ-006); `weights` applies to `priority_weighted` only. */
export interface ProgressConfig {
  rule: ProgressRuleName;
  weights?: Partial<PriorityWeights>;
}
export const DEFAULT_PROGRESS_CONFIG: ProgressConfig = { rule: "task_count" };

/** What a rule reads of a task. */
export interface ProgressTask {
  status: TaskStatus;
  priority: TaskPriority | null;
}

export const PROGRESS_FORMULAS: Readonly<Record<ProgressRuleName, string>> = {
  task_count: "done tasks ÷ (all tasks − cancelled tasks)",
  priority_weighted: "weight of done tasks ÷ weight of (all tasks − cancelled tasks), weighted by priority",
};

export interface ProgressInputs {
  total: number;
  cancelled: number;
  /** Tasks the rule counts: all but cancelled. */
  counted: number;
  done: number;
  /** `priority_weighted` only. */
  weights?: PriorityWeights;
  counted_weight?: number;
  done_weight?: number;
}

export interface ProgressResult {
  rule: ProgressRuleName;
  formula: string;
  inputs: ProgressInputs;
  /** 0 – 1; null when no task is left to count (OQ-096). */
  value: number | null;
}

export class ProgressConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProgressConfigError";
  }
}

function weightsOf(config: ProgressConfig): PriorityWeights {
  const weights = { ...DEFAULT_PRIORITY_WEIGHTS, ...config.weights };
  for (const [key, weight] of Object.entries(weights)) {
    if (!Number.isFinite(weight) || weight <= 0) {
      throw new ProgressConfigError(`weight of ${key} must be a positive number`);
    }
  }
  return weights;
}

/** The project's progress under `config`, with the rule and inputs that produced it (FR-6.7). */
export function computeProgress(
  tasks: readonly ProgressTask[],
  config: ProgressConfig = DEFAULT_PROGRESS_CONFIG,
): ProgressResult {
  if (!(PROGRESS_RULES as readonly string[]).includes(config.rule)) {
    throw new ProgressConfigError(`unknown progress rule: ${String(config.rule)}`);
  }
  const counted = tasks.filter((t) => t.status !== "cancelled");
  const done = counted.filter((t) => t.status === "done");
  const inputs: ProgressInputs = {
    total: tasks.length,
    cancelled: tasks.length - counted.length,
    counted: counted.length,
    done: done.length,
  };
  const result = (value: number | null): ProgressResult => ({
    rule: config.rule,
    formula: PROGRESS_FORMULAS[config.rule],
    inputs,
    value,
  });

  if (config.rule === "task_count") {
    return result(counted.length === 0 ? null : done.length / counted.length);
  }
  const weights = weightsOf(config);
  const weigh = (list: readonly ProgressTask[]) =>
    list.reduce((sum, t) => sum + weights[t.priority ?? "none"], 0);
  inputs.weights = weights;
  inputs.counted_weight = weigh(counted);
  inputs.done_weight = weigh(done);
  return result(inputs.counted_weight === 0 ? null : inputs.done_weight / inputs.counted_weight);
}
