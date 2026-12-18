// Audit log entries (FR-10.5, OQ-030). Written in the transaction of the change it records, so an entry exists
// exactly when the change does. T-039 builds the audit service and the read endpoint on this.
import { sql } from "drizzle-orm";
import { auditLog } from "./schema/events.js";
import type { TenantTransaction } from "./tenant.js";

export interface AuditEntry {
  /** What happened, `<target>.<verb>`, e.g. `member.role_changed`. */
  action: string;
  targetType: string;
  targetId: string;
  before?: unknown;
  after?: unknown;
  /** Null or absent for an organization-level action. */
  projectId?: string | null;
  /** Default `user`: the acting user of the tenant context. */
  actorType?: "user" | "agent" | "system";
  /** Default: the acting user of the tenant context (`app.current_user_id()`). */
  actorId?: string | null;
}

/** Appends one audit entry for the current organization. */
export async function recordAudit(tx: TenantTransaction, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLog).values({
    organizationId: sql`app.current_org_id()`,
    projectId: entry.projectId ?? null,
    actorType: entry.actorType ?? "user",
    ...(entry.actorId !== undefined ? { actorId: entry.actorId } : {}),
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId,
    before: entry.before ?? null,
    after: entry.after ?? null,
  });
}
