// What every queue job carries (ARCHITECTURE.md §2, NFR-10): the organization it runs for, and the acting user
// when there is one. A job without a valid `organization_id` is refused before it touches the database.
import type { TenantContext } from "@pip/db";
import { UnrecoverableError } from "bullmq";

export interface TenantJobData {
  organization_id: string;
  /** The user the job acts for; absent for system jobs. */
  user_id?: string | null;
  /** The project the job concerns, kept on its dead letter. */
  project_id?: string | null;
  /** The stored event the job processes, kept on its dead letter. */
  event_id?: string | null;
  [key: string]: unknown;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** The job cannot run at all: no tenant to run it in. Not retried, not dead-lettered (no organization). */
export class JobRefusedError extends UnrecoverableError {
  constructor(message: string) {
    super(message);
    this.name = "JobRefusedError";
  }
}

/** The tenant context of a job, or `JobRefusedError` when `organization_id` (or `user_id`) is not a UUID. */
export function readTenant(data: unknown): TenantContext {
  const record = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  if (!isUuid(record.organization_id)) {
    throw new JobRefusedError("job refused: organization_id is missing or not a UUID");
  }
  const userId = record.user_id;
  if (userId != null && !isUuid(userId)) {
    throw new JobRefusedError("job refused: user_id is not a UUID");
  }
  return { orgId: record.organization_id, userId: userId ?? null };
}
