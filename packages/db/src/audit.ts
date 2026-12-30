// The audit log service (T-039, FR-10.5, OQ-030, OQ-079): the one writer REST, MCP and worker paths use, and
// the read behind the organization's audit endpoint. An entry is written in the transaction of the change it
// records, so it exists exactly when the change does. `before` / `after` never hold a secret or a token hash.
import type { AuditAction, AuditActorType } from "@pip/contracts";
import { and, desc, eq, gte, inArray, lte, type SQL, sql } from "drizzle-orm";
import { auditLog } from "./schema/events.js";
import { users } from "./schema/tenancy.js";
import type { TenantTransaction } from "./tenant.js";

export interface AuditEntry {
  /** What happened, `<target>.<verb>`, e.g. `member.role_changed`; listed in `AUDIT_ACTIONS`. */
  action: AuditAction;
  targetType: string;
  targetId: string;
  before?: unknown;
  after?: unknown;
  /** Null or absent for an organization-level action. */
  projectId?: string | null;
  /** Default `user` when the tenant context has an acting user, else `system`. */
  actorType?: AuditActorType;
  /** Default: the acting user of the tenant context (`app.current_user_id()`). */
  actorId?: string | null;
  /**
   * Default: the current organization. A client's write through a share (`withShare`) is audited in the
   * project's organization instead (T-081, OQ-178): pass `share`.
   */
  organization?: "current" | "share";
}

/** Appends one audit entry for the current organization, or for the shared project's one. */
export async function recordAudit(tx: TenantTransaction, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLog).values({
    organizationId:
      entry.organization === "share" ? sql`app.share_organization_id()` : sql`app.current_org_id()`,
    projectId: entry.projectId ?? null,
    actorType: entry.actorType ?? sql`case when app.current_user_id() is null then 'system' else 'user' end`,
    ...(entry.actorId !== undefined ? { actorId: entry.actorId } : {}),
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId,
    before: entry.before ?? null,
    after: entry.after ?? null,
  });
}

export interface AuditRecord {
  id: string;
  action: AuditAction;
  actor: { type: AuditActorType; id: string | null; name: string | null };
  projectId: string | null;
  targetType: string;
  targetId: string;
  before: unknown;
  after: unknown;
  createdAt: Date;
}

export interface AuditFilter {
  actions?: readonly AuditAction[];
  actorId?: string;
  projectId?: string;
  targetType?: string;
  targetId?: string;
  /** Inclusive bounds on `created_at`. */
  from?: Date;
  to?: Date;
  offset?: number;
  limit?: number;
}

/**
 * Audit entries of the current organization, newest first, one more than `limit` read to tell whether a next
 * page exists. Filters on the organization explicitly, as RLS does.
 */
export async function listAuditEntries(
  tx: TenantTransaction,
  filter: AuditFilter = {},
): Promise<{ items: AuditRecord[]; hasMore: boolean }> {
  const conditions: (SQL | undefined)[] = [
    eq(auditLog.organizationId, sql`app.current_org_id()`),
    filter.actions?.length ? inArray(auditLog.action, [...filter.actions]) : undefined,
    filter.actorId ? eq(auditLog.actorId, filter.actorId) : undefined,
    filter.projectId ? eq(auditLog.projectId, filter.projectId) : undefined,
    filter.targetType ? eq(auditLog.targetType, filter.targetType) : undefined,
    filter.targetId ? eq(auditLog.targetId, filter.targetId) : undefined,
    filter.from ? gte(auditLog.createdAt, filter.from) : undefined,
    filter.to ? lte(auditLog.createdAt, filter.to) : undefined,
  ];
  const limit = filter.limit ?? 50;
  const rows = await tx
    .select({
      id: auditLog.id,
      action: auditLog.action,
      actorType: auditLog.actorType,
      actorId: auditLog.actorId,
      actorName: users.name,
      projectId: auditLog.projectId,
      targetType: auditLog.targetType,
      targetId: auditLog.targetId,
      before: auditLog.before,
      after: auditLog.after,
      createdAt: auditLog.createdAt,
    })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorId))
    .where(and(...conditions))
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .offset(filter.offset ?? 0)
    .limit(limit + 1);
  const items = rows.slice(0, limit).map(({ actorType, actorId, actorName, action, ...row }) => ({
    ...row,
    action: action as AuditAction,
    actor: { type: actorType as AuditActorType, id: actorId, name: actorName },
  }));
  return { items, hasMore: rows.length > limit };
}
