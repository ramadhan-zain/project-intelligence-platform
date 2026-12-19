// Dead-letter replay (FR-9.12, `make replay-dead-letters`): re-enqueue each dead letter not yet replayed onto
// its queue with its original name and data, then mark it replayed. The job id is derived from the dead letter,
// so two runs at once enqueue it once. Runs as the owner role: it crosses organizations unless one is named.
import {
  type Database,
  type DeadLetterFilter,
  listPendingDeadLetters,
  markDeadLetterReplayed,
} from "@pip/db";
import type { Queue } from "bullmq";

export interface ReplayResult {
  replayed: number;
  /** Dead letters of a queue this run does not know. */
  skipped: number;
}

export async function replayDeadLetters(
  ownerDb: Database,
  queueFor: (name: string) => Queue | undefined,
  filter: DeadLetterFilter = {},
): Promise<ReplayResult> {
  const result: ReplayResult = { replayed: 0, skipped: 0 };
  for (const letter of await listPendingDeadLetters(ownerDb, filter)) {
    const queue = queueFor(letter.queue);
    if (!queue) {
      result.skipped += 1;
      continue;
    }
    await queue.add(letter.jobName, letter.jobData, { jobId: `replay-${letter.id}` });
    if (await markDeadLetterReplayed(ownerDb, letter.id)) result.replayed += 1;
  }
  return result;
}
