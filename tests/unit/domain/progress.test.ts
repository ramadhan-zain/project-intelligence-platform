// Progress rules (T-018, FR-6.7, BR-016, BR-008, AC-13, OQ-006, OQ-096).
import { readFileSync } from "node:fs";
import { CANONICAL_TASK_STATUSES, TASK_PRIORITIES as CONTRACT_PRIORITIES } from "@pip/contracts";
import {
  computeProgress,
  DEFAULT_PRIORITY_WEIGHTS,
  PROGRESS_FORMULAS,
  ProgressConfigError,
  type ProgressTask,
  TASK_PRIORITIES,
  TASK_STATUSES,
} from "@pip/domain";
import { describe, expect, it } from "vitest";

const task = (status: ProgressTask["status"], priority: ProgressTask["priority"] = null): ProgressTask => ({
  status,
  priority,
});

describe("values", () => {
  it("match the contract's task statuses and priorities", () => {
    expect(TASK_STATUSES).toEqual(CANONICAL_TASK_STATUSES);
    expect(TASK_PRIORITIES).toEqual(CONTRACT_PRIORITIES);
  });
});

describe("task_count rule (OQ-006)", () => {
  it("is done ÷ (all − cancelled), with rule, formula and inputs", () => {
    const tasks = [task("done"), task("done"), task("in_progress"), task("todo"), task("cancelled")];
    expect(computeProgress(tasks)).toEqual({
      rule: "task_count",
      formula: PROGRESS_FORMULAS.task_count,
      inputs: { total: 5, cancelled: 1, counted: 4, done: 2 },
      value: 0.5,
    });
  });

  it("is null with nothing to count, and 1 when everything counted is done (OQ-096)", () => {
    expect(computeProgress([]).value).toBeNull();
    expect(computeProgress([task("cancelled")]).value).toBeNull();
    expect(computeProgress([task("done"), task("cancelled")]).value).toBe(1);
    expect(computeProgress([task("blocked")]).value).toBe(0);
  });
});

describe("priority_weighted rule (OQ-096)", () => {
  it("weights tasks by priority, no priority as medium", () => {
    const tasks = [
      task("done", "urgent"),
      task("todo", "low"),
      task("todo", null),
      task("cancelled", "urgent"),
    ];
    const result = computeProgress(tasks, { rule: "priority_weighted" });
    expect(result).toEqual({
      rule: "priority_weighted",
      formula: PROGRESS_FORMULAS.priority_weighted,
      inputs: {
        total: 4,
        cancelled: 1,
        counted: 3,
        done: 1,
        weights: DEFAULT_PRIORITY_WEIGHTS,
        counted_weight: 8,
        done_weight: 5,
      },
      value: 5 / 8,
    });
  });

  it("takes a project's weights and refuses bad ones", () => {
    const tasks = [task("done", "high"), task("todo", "low")];
    const result = computeProgress(tasks, { rule: "priority_weighted", weights: { high: 1 } });
    expect(result.value).toBe(0.5);
    expect(result.inputs.weights?.high).toBe(1);
    expect(computeProgress([task("cancelled")], { rule: "priority_weighted" }).value).toBeNull();
    expect(() => computeProgress(tasks, { rule: "priority_weighted", weights: { low: 0 } })).toThrow(
      ProgressConfigError,
    );
    expect(() => computeProgress(tasks, { rule: "priority_weighted", weights: { low: Number.NaN } })).toThrow(
      ProgressConfigError,
    );
  });

  it("refuses an unknown rule", () => {
    expect(() => computeProgress([], { rule: "commit_count" as never })).toThrow(ProgressConfigError);
  });
});

describe("no Git activity as input (BR-008)", () => {
  it("progress and risk rules never name commits, lines or other Git activity", () => {
    for (const file of ["progress.ts", "risks.ts"]) {
      const source = readFileSync(new URL(`../../../packages/domain/src/${file}`, import.meta.url), "utf8");
      // Comments may cite BR-008; code may not take such an input.
      const code = source.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(code).not.toMatch(/commit|lines?_?of_?code|\bloc\b|additions|deletions|churn|pull_?request/i);
    }
  });
});
