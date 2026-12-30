// Traceability chain states and gaps (T-085, FR-5.10, OQ-184, OQ-186).

import { qaState, type TraceInput, type TraceQaInput, traceChain } from "@pip/domain";
import { describe, expect, it } from "vitest";

const empty: TraceInput = {
  specifications: 0,
  designReferences: [],
  tasks: [],
  qaResults: [],
  clientApprovals: [],
  judgedVersion: 1,
};
const states = (input: Partial<TraceInput>) =>
  Object.fromEntries(traceChain({ ...empty, ...input }).steps.map((s) => [s.step, s.state]));
const qa = (title: string, result: string | null, testedAt: string | null, taskId: string | null = null) =>
  ({ taskId, title, result, testedAt }) satisfies TraceQaInput;

describe("traceChain", () => {
  it("shows every step, in chain order, as a gap when nothing is linked", () => {
    const chain = traceChain(empty);
    expect(chain.steps).toEqual([
      { step: "specification", state: "gap" },
      { step: "task", state: "gap" },
      { step: "code", state: "gap" },
      { step: "merged", state: "gap" },
      { step: "qa", state: "gap" },
      { step: "client_acceptance", state: "gap" },
    ]);
    expect(chain.tasks).toEqual([]);
  });

  it("is done end to end when every link is there", () => {
    expect(
      states({
        specifications: 1,
        tasks: [{ id: "t1", status: "done", hasGitLinks: true, stage: "released" }],
        qaResults: [qa("Pay by card", "passed", "2027-01-02T10:00:00Z", "t1")],
        clientApprovals: [{ version: 1, status: "approved", createdAt: "2027-01-03T10:00:00Z" }],
      }),
    ).toEqual({
      specification: "done",
      task: "done",
      code: "done",
      merged: "done",
      qa: "done",
      client_acceptance: "done",
    });
  });

  it("counts an approved design reference as the specification; an unapproved one is in progress", () => {
    expect(states({ designReferences: [{ approvalStatus: "approved" }] }).specification).toBe("done");
    expect(states({ designReferences: [{ approvalStatus: "pending" }] }).specification).toBe("in_progress");
  });

  it("takes the worst task for code and merged, and keeps each task's own steps", () => {
    const chain = traceChain({
      ...empty,
      tasks: [
        { id: "merged", status: "done", hasGitLinks: true, stage: "merged" },
        { id: "open-pr", status: "in_progress", hasGitLinks: true, stage: "active_branch" },
        { id: "no-git", status: "todo", hasGitLinks: false, stage: "none" },
      ],
    });
    expect(chain.steps.find((s) => s.step === "code")?.state).toBe("gap");
    expect(chain.steps.find((s) => s.step === "merged")?.state).toBe("gap");
    expect(chain.tasks.map((t) => [t.id, t.code, t.merged])).toEqual([
      ["merged", "done", "done"],
      ["open-pr", "done", "in_progress"],
      ["no-git", "gap", "gap"],
    ]);
  });

  it("shows a cancelled task but never counts it, nor its QA results", () => {
    const chain = traceChain({
      ...empty,
      tasks: [{ id: "c", status: "cancelled", hasGitLinks: false, stage: "none" }],
      qaResults: [qa("Old", "failed", "2027-01-01T00:00:00Z", "c")],
    });
    expect(chain.tasks).toMatchObject([{ id: "c", counted: false, code: "gap" }]);
    expect(Object.fromEntries(chain.steps.map((s) => [s.step, s.state]))).toMatchObject({
      task: "gap",
      code: "gap",
      merged: "gap",
      qa: "gap",
    });
  });

  it("judges client acceptance on the given version, newest approval first, withdrawn ignored", () => {
    const at = (d: number) => `2027-01-0${d}T00:00:00Z`;
    expect(
      states({ judgedVersion: 2, clientApprovals: [{ version: 1, status: "approved", createdAt: at(1) }] })
        .client_acceptance,
    ).toBe("gap");
    expect(
      states({
        clientApprovals: [
          { version: 1, status: "rejected", createdAt: at(1) },
          { version: 1, status: "pending", createdAt: at(2) },
        ],
      }).client_acceptance,
    ).toBe("in_progress");
    expect(
      states({
        clientApprovals: [
          { version: 1, status: "rejected", createdAt: at(1) },
          { version: 1, status: "withdrawn", createdAt: at(2) },
        ],
      }).client_acceptance,
    ).toBe("failed");
  });
});

describe("qaState", () => {
  it("is a gap without results and in progress while a test is only planned", () => {
    expect(qaState([])).toBe("gap");
    expect(qaState([qa("A", null, null)])).toBe("in_progress");
    expect(qaState([qa("A", "passed", "2027-01-01T00:00:00Z"), qa("B", null, null)])).toBe("in_progress");
  });

  it("uses the newest completed result of each test: a retest that passes clears a failure", () => {
    expect(
      qaState([qa("A", "failed", "2027-01-01T00:00:00Z"), qa("A", "passed", "2027-01-02T00:00:00Z")]),
    ).toBe("done");
    expect(
      qaState([qa("A", "passed", "2027-01-01T00:00:00Z"), qa("A", "failed", "2027-01-02T00:00:00Z")]),
    ).toBe("failed");
  });

  it("tells tests of different tasks apart by task, and needs one pass among skips", () => {
    expect(
      qaState([
        qa("A", "passed", "2027-01-02T00:00:00Z", "t1"),
        qa("A", "failed", "2027-01-01T00:00:00Z", "t2"),
      ]),
    ).toBe("failed");
    expect(qaState([qa("A", "skipped", "2027-01-01T00:00:00Z")])).toBe("in_progress");
    expect(qaState([qa("A", "blocked", "2027-01-01T00:00:00Z")])).toBe("in_progress");
  });
});
