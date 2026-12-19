// Gantt bar dates (T-117, OQ-035).
import { progressTiles, scheduleBar } from "@pip/domain";
import { describe, expect, it } from "vitest";

describe("scheduleBar", () => {
  it("uses the task's own start date first", () => {
    expect(
      scheduleBar({
        startDate: "2026-12-01",
        dueDate: "2026-12-10",
        firstInProgressAt: new Date("2026-11-20"),
      }),
    ).toEqual({ start: "2026-12-01", due: "2026-12-10", startDerivation: "start_date" });
  });

  it("derives the start from the first move to in_progress", () => {
    expect(
      scheduleBar({
        startDate: null,
        dueDate: "2026-12-10",
        firstInProgressAt: new Date("2026-12-03T22:15:00Z"),
      }),
    ).toEqual({ start: "2026-12-03", due: "2026-12-10", startDerivation: "first_in_progress" });
  });

  it("has no start when neither is known: a due-date marker or unscheduled", () => {
    expect(scheduleBar({ startDate: null, dueDate: "2026-12-10", firstInProgressAt: null })).toEqual({
      start: null,
      due: "2026-12-10",
      startDerivation: "none",
    });
    expect(scheduleBar({ startDate: null, dueDate: null, firstInProgressAt: null })).toEqual({
      start: null,
      due: null,
      startDerivation: "none",
    });
  });
});

describe("progressTiles (OQ-107)", () => {
  it("puts every task but cancelled in exactly one tile", () => {
    const tiles = progressTiles([
      { status: "done", hasOpenBlocker: false },
      { status: "done", hasOpenBlocker: true },
      { status: "cancelled", hasOpenBlocker: false },
      { status: "blocked", hasOpenBlocker: true },
      { status: "in_progress", hasOpenBlocker: false },
      { status: "in_review", hasOpenBlocker: false },
      { status: "in_progress", hasOpenBlocker: true },
      { status: "todo", hasOpenBlocker: true },
      { status: "todo", hasOpenBlocker: false },
      { status: "backlog", hasOpenBlocker: false },
    ]);
    expect(tiles).toEqual({ done: 2, blocked: 1, waiting: 2, in_progress: 2, ready: 2 });
  });
});
