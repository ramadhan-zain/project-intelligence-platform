// Context caching and invalidation (T-061, FR-7.8, NFR-4, OQ-147). An answer of the context engine is stored in
// PostgreSQL under its operation, its normalized input and the caller's standing, with the project's versions of
// the kinds of record the operation reads. It is served again while those versions are unchanged and it is
// younger than `CONTEXT_CACHE_TTL_MS`; triggers bump a kind's version in the same transaction as any change to
// its records (migration 0025), so a task update invalidates the answers that read tasks and no others. Entries
// live in the caller's tenant transaction: they never cross organizations, and the standing keeps users of one
// project with different reach apart.
import { createHash } from "node:crypto";
import {
  type ContextKind,
  type ContextVersions,
  contextVersionsOf,
  countContextHit,
  findContextEntry,
  type Project,
  storeContextEntry,
  type TenantTransaction,
} from "@pip/db";
import type { Actor } from "@pip/domain";

/** The part of the engine's `ContextScope` the cache reads (index.ts re-exports this module). */
interface CacheScope {
  project: Project;
  actor: Actor;
}

/**
 * How long an answer is served while its inputs are unchanged. It bounds what the versions do not track: names of
 * users, and answers that depend on the date (overdue, `since`).
 */
export const CONTEXT_CACHE_TTL_MS = 5 * 60_000;

/** The kinds of record each operation reads (and so the changes that invalidate it). */
export const CONTEXT_OPERATIONS = {
  project_overview: ["project", "tasks", "documents", "activity"],
  repository_context: ["project", "tasks", "documents", "decisions", "activity"],
  project_tasks: ["project", "tasks"],
  recent_activity: ["project", "activity", "tasks", "documents"],
  project_requirements: ["requirements", "tasks"],
  technical_decisions: ["project", "decisions"],
  document: ["project", "documents"],
  related_entities: ["project", "tasks", "git", "requirements", "documents", "decisions"],
} as const satisfies Record<string, readonly ContextKind[]>;
export type ContextOperation = keyof typeof CONTEXT_OPERATIONS;

const sha256 = (value: unknown) => createHash("sha256").update(stableJson(value)).digest("hex");

/** JSON with object keys sorted and `undefined` dropped, so equal inputs hash equal. */
function stableJson(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map((v) => stableJson(v ?? null)).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** What the caller may see in the project: the same standing reads the same answer. */
function standingOf(scope: CacheScope): unknown {
  const { project, actor } = scope;
  return {
    user: actor.userId,
    organizations: actor.organizations,
    project: actor.projects.filter((m) => m.projectId === project.id),
    shares: actor.shares.filter((s) => s.projectId === project.id),
    visibility: project.visibility,
  };
}

const sameVersions = (a: ContextVersions, b: ContextVersions, kinds: readonly ContextKind[]) =>
  kinds.every((k) => (a[k] ?? 0) === (b[k] ?? 0));

export interface CachedAnswer<T> {
  value: T;
  cached: boolean;
}

/**
 * The answer of `compute` for `operation` and `input`, from the cache when it is still valid. Answers are JSON:
 * what is served from the cache equals what was computed. A failing `compute` stores nothing.
 */
export async function cachedContext<T>(
  tx: TenantTransaction,
  scope: CacheScope,
  operation: ContextOperation,
  input: unknown,
  compute: () => Promise<T>,
  now: Date = new Date(),
): Promise<CachedAnswer<T>> {
  const kinds = CONTEXT_OPERATIONS[operation];
  const key = {
    projectId: scope.project.id,
    operation,
    inputHash: sha256(input),
    standingHash: sha256(standingOf(scope)),
  };
  // Versions first: a change committed while the answer is computed leaves it under older versions, never newer.
  const versions = await contextVersionsOf(tx, scope.project.id, kinds);
  const entry = await findContextEntry(tx, key);
  const fresh = entry && now.getTime() - entry.createdAt.getTime() < CONTEXT_CACHE_TTL_MS;
  if (entry && fresh && sameVersions(entry.inputVersions, versions, kinds)) {
    await countContextHit(tx, key);
    return { value: entry.result as T, cached: true };
  }
  const value = JSON.parse(JSON.stringify(await compute())) as T;
  await storeContextEntry(
    tx,
    key,
    { inputVersions: versions, result: value, createdAt: now },
    new Date(now.getTime() - CONTEXT_CACHE_TTL_MS),
  );
  return { value, cached: false };
}
