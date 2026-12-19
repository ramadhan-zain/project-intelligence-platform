// Gantt bar dates (T-117, FR-5.13, OQ-035, D-006). The source gives a due date only, so a bar's start is the
// task's own `start_date`, else the day it first moved to `in_progress` (from its history), else none: a task with
// only a due date is a milestone-style marker, one with neither goes to the "Unscheduled" lane.

export const START_DERIVATIONS = ["start_date", "first_in_progress", "none"] as const;
export type StartDerivation = (typeof START_DERIVATIONS)[number];

export interface ScheduleInput {
  /** `YYYY-MM-DD`. */
  startDate: string | null;
  dueDate: string | null;
  /** When the task first entered `in_progress`, if it ever did. */
  firstInProgressAt: Date | null;
}

export interface ScheduleBar {
  /** `YYYY-MM-DD`, or null when nothing gives a start. */
  start: string | null;
  due: string | null;
  startDerivation: StartDerivation;
}

/** The calendar day of a timestamp, in UTC. */
const day = (d: Date) => d.toISOString().slice(0, 10);

/** Where the task's bar starts and ends, and how the start was found (OQ-035). */
export function scheduleBar(task: ScheduleInput): ScheduleBar {
  if (task.startDate) return { start: task.startDate, due: task.dueDate, startDerivation: "start_date" };
  if (task.firstInProgressAt) {
    const start = day(task.firstInProgressAt);
    return { start, due: task.dueDate, startDerivation: "first_in_progress" };
  }
  return { start: null, due: task.dueDate, startDerivation: "none" };
}
