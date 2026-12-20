import type { SyncResultValue } from "@pip/db";

/** What processing one event comes to: its `sync_results` row (FR-9.9, OQ-044). */
export interface Outcome {
  result: SyncResultValue;
  /** Required unless `applied`. */
  reason: string | null;
}
