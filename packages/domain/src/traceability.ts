// The traceability chain of a requirement (T-085, FR-5.10; OQ-184, OQ-186): the state of each step from what is
// linked to it, so a missing link shows as a gap instead of being left out.
import type { DeliveryStage } from "./branch-state.js";

export const TRACE_STEPS = ["specification", "task", "code", "merged", "qa", "client_acceptance"] as const;
export type TraceStep = (typeof TRACE_STEPS)[number];

/** Worst first: a requirement's step is the worst of its tasks'. */
export const TRACE_STATES = ["gap", "failed", "in_progress", "done"] as const;
export type TraceState = (typeof TRACE_STATES)[number];

export interface TraceQaInput {
  /** The task tested; null when the test is of the requirement alone. */
  taskId: string | null;
  title: string;
  /** `passed`, `failed`, `blocked`, `skipped`; null until the test is completed. */
  result: string | null;
  /** RFC 3339; null until the test is completed. */
  testedAt: string | null;
}

export interface TraceTaskInput {
  id: string;
  status: string;
  /** Any linked commit, pull request or branch. */
  hasGitLinks: boolean;
  stage: DeliveryStage;
}

export interface TraceApprovalInput {
  /** The requirement version asked about. */
  version: number | null;
  /** `pending`, `approved`, `rejected`, `withdrawn`. */
  status: string;
  /** RFC 3339. */
  createdAt: string;
}

export interface TraceInput {
  /** Linked `specification` documents the reader may read. */
  specifications: number;
  designReferences: readonly { approvalStatus: string }[];
  tasks: readonly TraceTaskInput[];
  /** QA results of the requirement and of its tasks; those of a cancelled task never count. */
  qaResults: readonly TraceQaInput[];
  /** Client approvals of the requirement. */
  clientApprovals: readonly TraceApprovalInput[];
  /** The version client acceptance is judged on: the latest approved one, else the latest. */
  judgedVersion: number;
}

export interface TraceTaskSteps {
  code: TraceState;
  merged: TraceState;
  qa: TraceState;
}

export interface TraceChain {
  steps: { step: TraceStep; state: TraceState }[];
  /** Per task, in input order; cancelled tasks too, though they never count. */
  tasks: ({ id: string; counted: boolean } & TraceTaskSteps)[];
}

const worst = (states: readonly TraceState[]): TraceState =>
  states.reduce<TraceState>((a, b) => (TRACE_STATES.indexOf(b) < TRACE_STATES.indexOf(a) ? b : a), "done");

function specificationState(input: TraceInput): TraceState {
  if (input.specifications > 0) return "done";
  if (input.designReferences.some((d) => d.approvalStatus === "approved")) return "done";
  return input.designReferences.length > 0 ? "in_progress" : "gap";
}

const codeState = (t: TraceTaskInput): TraceState => (t.hasGitLinks ? "done" : "gap");

function mergedState(t: TraceTaskInput): TraceState {
  if (t.stage === "merged" || t.stage === "released") return "done";
  return t.hasGitLinks ? "in_progress" : "gap";
}

/** The QA state of a set of results: per test (task and title) the newest completed result counts (OQ-186). */
export function qaState(results: readonly TraceQaInput[]): TraceState {
  if (results.length === 0) return "gap";
  const tests = new Map<string, TraceQaInput[]>();
  for (const r of results) {
    const key = `${r.taskId ?? ""}\n${r.title}`;
    tests.set(key, [...(tests.get(key) ?? []), r]);
  }
  const newest = [...tests.values()].map(
    (rs) =>
      rs
        .filter((r) => r.result !== null && r.testedAt !== null)
        .sort((a, b) => Date.parse(b.testedAt as string) - Date.parse(a.testedAt as string))[0],
  );
  if (newest.some((r) => r?.result === "failed")) return "failed";
  const allSettled = newest.every((r) => r?.result === "passed" || r?.result === "skipped");
  return allSettled && newest.some((r) => r?.result === "passed") ? "done" : "in_progress";
}

function clientState(input: TraceInput): TraceState {
  const newest = input.clientApprovals
    .filter((a) => a.status !== "withdrawn" && a.version === input.judgedVersion)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  if (!newest) return "gap";
  if (newest.status === "approved") return "done";
  return newest.status === "rejected" ? "failed" : "in_progress";
}

/** The chain's steps in order, and each task's own steps. */
export function traceChain(input: TraceInput): TraceChain {
  const tasks = input.tasks.map((t) => ({
    id: t.id,
    counted: t.status !== "cancelled",
    code: codeState(t),
    merged: mergedState(t),
    qa: qaState(input.qaResults.filter((q) => q.taskId === t.id)),
  }));
  const counted = tasks.filter((t) => t.counted);
  const across = (step: "code" | "merged"): TraceState =>
    counted.length === 0 ? "gap" : worst(counted.map((t) => t[step]));
  const cancelled = new Set(tasks.filter((t) => !t.counted).map((t) => t.id));
  const qa = qaState(input.qaResults.filter((q) => q.taskId === null || !cancelled.has(q.taskId)));
  return {
    steps: [
      { step: "specification", state: specificationState(input) },
      { step: "task", state: counted.length > 0 ? "done" : "gap" },
      { step: "code", state: across("code") },
      { step: "merged", state: across("merged") },
      { step: "qa", state: qa },
      { step: "client_acceptance", state: clientState(input) },
    ],
    tasks,
  };
}
