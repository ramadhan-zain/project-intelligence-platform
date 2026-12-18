// Realtime project changes (T-038, FR-9.10, OQ-081). Whoever applies a change (the worker's event processor,
// an API write) calls `notifyProjectChange` in the same transaction: PostgreSQL delivers the notification on
// commit only, and never for a rollback. The API's SSE hub listens on `PROJECT_CHANGES_CHANNEL`.
import { ProjectChangeNotice } from "@pip/contracts";
import { sql } from "drizzle-orm";
import type { TenantTransaction } from "./tenant.js";

export const PROJECT_CHANGES_CHANNEL = "project_changes";

/**
 * Queues `notice` on `project_changes` for when `tx` commits. The project must belong to the transaction's
 * organization (RLS hides any other), else this throws and nothing is sent.
 */
export async function notifyProjectChange(tx: TenantTransaction, notice: ProjectChangeNotice): Promise<void> {
  const payload = JSON.stringify(ProjectChangeNotice.parse(notice));
  const rows = await tx.execute(
    sql`select pg_notify(${PROJECT_CHANGES_CHANNEL}, ${payload}) from projects where id = ${notice.project_id}`,
  );
  if (rows.length === 0) throw new Error(`project ${notice.project_id} is not in the current organization`);
}
