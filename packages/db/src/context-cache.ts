// Context cache storage (T-061, FR-7.8, OQ-147): the project's versions of each kind of record, and cached
// answers with the versions they were computed from. Every call runs in the caller's tenant transaction, so an
// entry is never read or written outside its organization.
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { type CONTEXT_KINDS, contextCache, contextVersions } from "./schema/context.js";
import type { TenantTransaction } from "./tenant.js";

export type ContextKind = (typeof CONTEXT_KINDS)[number];
export type ContextVersions = Partial<Record<ContextKind, number>>;

/** The project's current version of each of `kinds`; a kind never changed is version 0. */
export async function contextVersionsOf(
  tx: TenantTransaction,
  projectId: string,
  kinds: readonly ContextKind[],
): Promise<ContextVersions> {
  const rows = await tx
    .select({ kind: contextVersions.kind, version: contextVersions.version })
    .from(contextVersions)
    .where(and(eq(contextVersions.projectId, projectId), inArray(contextVersions.kind, [...kinds])));
  const versions: ContextVersions = {};
  for (const kind of kinds) versions[kind] = rows.find((r) => r.kind === kind)?.version ?? 0;
  return versions;
}

export interface ContextCacheKey {
  projectId: string;
  operation: string;
  inputHash: string;
  standingHash: string;
}

export interface ContextCacheEntry {
  inputVersions: ContextVersions;
  result: unknown;
  hits: number;
  createdAt: Date;
}

const keyOf = (key: ContextCacheKey) =>
  and(
    eq(contextCache.projectId, key.projectId),
    eq(contextCache.operation, key.operation),
    eq(contextCache.inputHash, key.inputHash),
    eq(contextCache.standingHash, key.standingHash),
  );

export async function findContextEntry(
  tx: TenantTransaction,
  key: ContextCacheKey,
): Promise<ContextCacheEntry | null> {
  const [row] = await tx
    .select({
      inputVersions: contextCache.inputVersions,
      result: contextCache.result,
      hits: contextCache.hits,
      createdAt: contextCache.createdAt,
    })
    .from(contextCache)
    .where(keyOf(key));
  return row ? { ...row, inputVersions: row.inputVersions as ContextVersions } : null;
}

export async function countContextHit(tx: TenantTransaction, key: ContextCacheKey): Promise<void> {
  await tx
    .update(contextCache)
    .set({ hits: sql`${contextCache.hits} + 1` })
    .where(keyOf(key));
}

/** Stores (or replaces) the answer for `key`, and drops the project's entries older than `expiredBefore`. */
export async function storeContextEntry(
  tx: TenantTransaction,
  key: ContextCacheKey,
  entry: { inputVersions: ContextVersions; result: unknown; createdAt: Date },
  expiredBefore: Date,
): Promise<void> {
  await tx
    .delete(contextCache)
    .where(and(eq(contextCache.projectId, key.projectId), lt(contextCache.createdAt, expiredBefore)));
  const values = {
    projectId: key.projectId,
    operation: key.operation,
    inputHash: key.inputHash,
    standingHash: key.standingHash,
    inputVersions: entry.inputVersions,
    result: entry.result,
    hits: 0,
    createdAt: entry.createdAt,
  };
  await tx
    .insert(contextCache)
    .values({ ...values, organizationId: sql`app.current_org_id()` })
    .onConflictDoUpdate({
      target: [
        contextCache.projectId,
        contextCache.operation,
        contextCache.inputHash,
        contextCache.standingHash,
      ],
      set: {
        inputVersions: values.inputVersions,
        result: values.result,
        hits: 0,
        createdAt: values.createdAt,
      },
    });
}
