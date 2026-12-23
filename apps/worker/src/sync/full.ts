// Full resynchronization of one repository (T-054, FR-3.17; OQ-130, OQ-131): every file is read again whatever
// its stored blob sha, tasks are offered again as events of the head commit, and what is gone from the source is
// marked, never deleted: a task gets a `task.deleted` event (status `cancelled`, history kept), a document or
// decision gets `source_removed_at`. The run is stored with its counts and diagnostics (OQ-132).
import type { SyncTarget, TenantTransaction } from "@pip/db";
import { runRepositorySync, type SyncReport } from "./initial.js";
import type { RepositoryReader } from "./reader.js";

/** Runs a full resync of `target` through `reader` in `tx`; `now` is the sync's time. */
export function runFullResync(
  tx: TenantTransaction,
  target: SyncTarget,
  reader: RepositoryReader,
  now: Date = new Date(),
): Promise<SyncReport> {
  return runRepositorySync(tx, target, reader, "full", now);
}
