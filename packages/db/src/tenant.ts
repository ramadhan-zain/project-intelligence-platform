import { sql } from "drizzle-orm";
import type { Database } from "./types.js";

/** The organization (and acting user, if any) every tenant query and job runs as (NFR-6, NFR-10). */
export interface TenantContext {
  orgId: string;
  /** Absent for system jobs that act for an organization without a user. */
  userId?: string | null;
}

export type TenantTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: unknown, name: string): asserts value is string {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new TypeError(`tenant context: ${name} must be a UUID`);
  }
}

/**
 * Runs `fn` in one transaction with `app.org_id` / `app.user_id` set transaction-locally
 * (`set_config(..., true)` = `SET LOCAL`), so RLS policies see the tenant and the setting never
 * outlives the transaction on a pooled connection (OQ-004).
 */
export async function withTenant<T>(
  db: Database,
  ctx: TenantContext,
  fn: (tx: TenantTransaction) => Promise<T>,
): Promise<T> {
  assertUuid(ctx.orgId, "orgId");
  if (ctx.userId != null) assertUuid(ctx.userId, "userId");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.org_id', ${ctx.orgId}, true), set_config('app.user_id', ${ctx.userId ?? ""}, true)`,
    );
    return fn(tx);
  });
}

/**
 * Runs `fn` as a signed-in user before any organization is chosen (sign-in, the organization switcher):
 * `app.user_id` is set, `app.org_id` is not, so RLS shows only the user's own memberships and their
 * organizations (OQ-041) and no tenant rows.
 */
export async function withUser<T>(
  db: Database,
  userId: string,
  fn: (tx: TenantTransaction) => Promise<T>,
): Promise<T> {
  assertUuid(userId, "userId");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.org_id', '', true), set_config('app.user_id', ${userId}, true)`,
    );
    return fn(tx);
  });
}

/** A client portal transaction (T-082, OQ-168): the shared-with organization, its member, and the shared project. */
export interface ShareContext {
  /** The organization the project is shared with: the caller's own, never the project's (BR-015). */
  orgId: string;
  userId: string;
  projectId: string;
}

/**
 * Runs `fn` as a member of the organization a project is shared with: `app.org_id` is that organization and
 * `app.share_project_id` the project, so the `share_read` policies (migration 0030) show exactly what the live
 * share lets this organization read of it (BR-014), checked again by the database on every statement.
 */
export async function withShare<T>(
  db: Database,
  ctx: ShareContext,
  fn: (tx: TenantTransaction) => Promise<T>,
): Promise<T> {
  assertUuid(ctx.orgId, "orgId");
  assertUuid(ctx.userId, "userId");
  assertUuid(ctx.projectId, "projectId");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.org_id', ${ctx.orgId}, true), set_config('app.user_id', ${ctx.userId}, true),
        set_config('app.share_project_id', ${ctx.projectId}, true)`,
    );
    return fn(tx);
  });
}
