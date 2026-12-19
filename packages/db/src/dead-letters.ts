// Dead letters (T-050, FR-9.12): a queue job that failed for the last time is kept with its error, so it can be
// inspected and replayed. The worker writes one inside the job's tenant scope; the replay command reads them
// as the owner role, across organizations, like `db:rotate-secrets`.
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { deadLetterEvents } from "./schema/events.js";
import type { TenantTransaction } from "./tenant.js";
import type { Database } from "./types.js";

export type DeadLetter = typeof deadLetterEvents.$inferSelect;

export interface NewDeadLetter {
  queue: string;
  jobName: string;
  jobData: unknown;
  error: string;
  attempts: number;
  /** Set when the job concerns a project; required with `eventId`. */
  projectId?: string | null;
  eventId?: string | null;
}

/** Stores a dead letter for the current organization. */
export async function recordDeadLetter(tx: TenantTransaction, entry: NewDeadLetter): Promise<DeadLetter> {
  const [row] = await tx
    .insert(deadLetterEvents)
    .values({
      organizationId: sql`app.current_org_id()`,
      projectId: entry.projectId ?? null,
      eventId: entry.eventId ?? null,
      queue: entry.queue,
      jobName: entry.jobName,
      jobData: entry.jobData ?? null,
      error: entry.error,
      attempts: Math.max(1, entry.attempts),
    })
    .returning();
  if (!row) throw new Error("dead letter not stored");
  return row;
}

export interface DeadLetterFilter {
  organizationId?: string;
  queue?: string;
  limit?: number;
}

/** Dead letters not yet replayed, oldest first. Owner role: crosses organizations unless one is named. */
export async function listPendingDeadLetters(
  db: Database,
  filter: DeadLetterFilter = {},
): Promise<DeadLetter[]> {
  return db
    .select()
    .from(deadLetterEvents)
    .where(
      and(
        isNull(deadLetterEvents.replayedAt),
        filter.organizationId ? eq(deadLetterEvents.organizationId, filter.organizationId) : undefined,
        filter.queue ? eq(deadLetterEvents.queue, filter.queue) : undefined,
      ),
    )
    .orderBy(asc(deadLetterEvents.createdAt), asc(deadLetterEvents.id))
    .limit(filter.limit ?? 1000);
}

/** Marks a dead letter replayed; false when another run marked it first. */
export async function markDeadLetterReplayed(db: Database, id: string): Promise<boolean> {
  const updated = await db
    .update(deadLetterEvents)
    .set({ replayedAt: new Date() })
    .where(and(eq(deadLetterEvents.id, id), isNull(deadLetterEvents.replayedAt)))
    .returning({ id: deadLetterEvents.id });
  return updated.length > 0;
}
