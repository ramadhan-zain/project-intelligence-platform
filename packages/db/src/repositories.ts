// Repositories of a project (T-033, T-122, FR-1.6, FR-1.7, OQ-075–OQ-077). Runs in the project's organization's
// tenant context and filters on `app.current_org_id()` explicitly. Registration, edit and removal are audited in
// their transaction (OQ-030). Removal is soft: the repository leaves the lists, its synchronized records stay.
import { and, asc, count, eq, isNull, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import { isUniqueViolation } from "./auth.js";
import { revokeIntegrationToken } from "./credentials.js";
import { VersionConflictError } from "./organizations.js";
import { integrationTokens } from "./schema/credentials.js";
import {
  type INTEGRATION_STATUSES,
  type REPOSITORY_PROVIDERS,
  repositories,
  repositoryIntegrations,
} from "./schema/tenancy.js";
import type { TenantTransaction } from "./tenant.js";

export type RepositoryProvider = (typeof REPOSITORY_PROVIDERS)[number];
export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];

export interface Repository {
  id: string;
  projectId: string;
  provider: RepositoryProvider;
  /** GitHub `owner/name`. */
  externalId: string;
  url: string;
  defaultBranch: string;
  integrationStatus: IntegrationStatus;
  lastSyncedAt: Date | null;
  version: number;
  createdAt: Date;
}

export interface NewRepository {
  provider: RepositoryProvider;
  externalId: string;
  url: string;
  defaultBranch: string;
}

/** The organization has registered this repository already, to this or another project (OQ-075). */
export class RepositoryRegisteredError extends Error {
  constructor() {
    super("repository already registered in the organization");
    this.name = "RepositoryRegisteredError";
  }
}

const currentOrg = sql`app.current_org_id()`;

/** The project's repositories that are not removed. */
const inProject = (projectId: string) =>
  and(
    eq(repositories.organizationId, currentOrg),
    eq(repositories.projectId, projectId),
    isNull(repositories.removedAt),
  );

const repositoryColumns = {
  id: repositories.id,
  projectId: repositories.projectId,
  provider: sql<RepositoryProvider>`${repositories.provider}`,
  externalId: repositories.externalId,
  url: repositories.url,
  defaultBranch: repositories.defaultBranch,
  integrationStatus: sql<IntegrationStatus>`${repositories.integrationStatus}`,
  lastSyncedAt: repositories.lastSyncedAt,
  version: repositories.version,
  createdAt: repositories.createdAt,
};

/** One page of a project's repositories, by external id. */
export async function listRepositories(
  tx: TenantTransaction,
  projectId: string,
  page: { offset?: number; limit?: number } = {},
): Promise<{ items: Repository[]; total: number }> {
  const where = inProject(projectId);
  const items = await tx
    .select(repositoryColumns)
    .from(repositories)
    .where(where)
    .orderBy(asc(sql`lower(${repositories.externalId})`), asc(repositories.id))
    .offset(page.offset ?? 0)
    .limit(page.limit ?? 50);
  const [counted] = await tx.select({ total: count() }).from(repositories).where(where);
  return { items, total: counted?.total ?? 0 };
}

/** The repository of the current organization with this id, or null; a removed one is null. */
export async function getRepository(tx: TenantTransaction, repositoryId: string): Promise<Repository | null> {
  const [row] = await tx
    .select(repositoryColumns)
    .from(repositories)
    .where(
      and(
        eq(repositories.organizationId, currentOrg),
        eq(repositories.id, repositoryId),
        isNull(repositories.removedAt),
      ),
    );
  return row ?? null;
}

/**
 * Registers a repository to a project of the current organization and audits it. Throws
 * `RepositoryRegisteredError` when the organization has the same provider and external id already, compared
 * case-insensitively; a transaction advisory lock on that key serializes concurrent registrations (OQ-075).
 */
export async function registerRepository(
  tx: TenantTransaction,
  projectId: string,
  input: NewRepository,
): Promise<Repository> {
  const key = `${input.provider}:${input.externalId.toLowerCase()}`;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${currentOrg}::text || ':' || ${key}, 0))`,
  );
  const same = await tx
    .select({ id: repositories.id, projectId: repositories.projectId, removedAt: repositories.removedAt })
    .from(repositories)
    .where(
      and(
        eq(repositories.organizationId, currentOrg),
        eq(repositories.provider, input.provider),
        sql`lower(${repositories.externalId}) = ${input.externalId.toLowerCase()}`,
      ),
    );
  if (same.some((r) => r.removedAt === null)) throw new RepositoryRegisteredError();

  // Registering a removed repository to its project again brings that row back, with its history (OQ-077).
  const removed = same.find((r) => r.projectId === projectId);
  let id: string;
  if (removed) {
    id = removed.id;
    await tx
      .update(repositories)
      .set({
        removedAt: null,
        externalId: input.externalId,
        url: input.url,
        defaultBranch: input.defaultBranch,
        version: sql`${repositories.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(repositories.id, id));
  } else
    try {
      const [row] = await tx
        .insert(repositories)
        .values({ organizationId: currentOrg, projectId, ...input })
        .returning({ id: repositories.id });
      if (!row) throw new Error("repository insert returned no row");
      id = row.id;
    } catch (err) {
      if (isUniqueViolation(err, "repositories_project_provider_external_key"))
        throw new RepositoryRegisteredError();
      throw err;
    }
  await recordAudit(tx, {
    action: "repository.registered",
    targetType: "repository",
    targetId: id,
    projectId,
    after: {
      provider: input.provider,
      external_id: input.externalId,
      url: input.url,
      default_branch: input.defaultBranch,
    },
  });
  const [created] = await tx
    .select(repositoryColumns)
    .from(repositories)
    .where(and(inProject(projectId), eq(repositories.id, id)));
  return created as Repository;
}

export interface RepositoryPatch {
  defaultBranch?: string;
}

/**
 * Changes a repository's default branch at `expectedVersion` and audits `repository.updated`; null when not found
 * (or removed). A stale version throws `VersionConflictError` with the current repository. The next sync reads
 * the new branch; nothing already synchronized is changed.
 */
export async function updateRepository(
  tx: TenantTransaction,
  projectId: string,
  repositoryId: string,
  expectedVersion: number,
  patch: RepositoryPatch,
): Promise<Repository | null> {
  const [locked] = await tx
    .select({ version: repositories.version, defaultBranch: repositories.defaultBranch })
    .from(repositories)
    .where(and(inProject(projectId), eq(repositories.id, repositoryId)))
    .for("update");
  if (!locked) return null;
  const current = async () => (await getRepository(tx, repositoryId)) as Repository;
  if (locked.version !== expectedVersion) throw new VersionConflictError(await current());
  if (patch.defaultBranch === undefined || patch.defaultBranch === locked.defaultBranch) return current();

  await tx
    .update(repositories)
    .set({ defaultBranch: patch.defaultBranch, version: locked.version + 1, updatedAt: new Date() })
    .where(eq(repositories.id, repositoryId));
  await recordAudit(tx, {
    action: "repository.updated",
    targetType: "repository",
    targetId: repositoryId,
    projectId,
    before: { default_branch: locked.defaultBranch },
    after: { default_branch: patch.defaultBranch },
  });
  return current();
}

/**
 * Removes a repository (OQ-077): sets `removed_at`, pauses its integrations and revokes their integration tokens,
 * so nothing synchronizes it any more; audits `repository.removed`. Its synchronized tasks, documents, decisions,
 * commits, pull requests, events and sync runs are kept unchanged as history. False when not found or removed.
 */
export async function removeRepository(
  tx: TenantTransaction,
  projectId: string,
  repositoryId: string,
): Promise<boolean> {
  const [row] = await tx
    .update(repositories)
    .set({ removedAt: sql`now()`, version: sql`${repositories.version} + 1`, updatedAt: new Date() })
    .where(and(inProject(projectId), eq(repositories.id, repositoryId)))
    .returning({
      provider: repositories.provider,
      externalId: repositories.externalId,
      defaultBranch: repositories.defaultBranch,
    });
  if (!row) return false;

  const integrations = await tx
    .update(repositoryIntegrations)
    .set({ status: "paused", updatedAt: new Date() })
    .where(eq(repositoryIntegrations.repositoryId, repositoryId))
    .returning({ id: repositoryIntegrations.id });
  for (const { id } of integrations) {
    const tokens = await tx
      .select({ id: integrationTokens.id })
      .from(integrationTokens)
      .where(and(eq(integrationTokens.integrationId, id), isNull(integrationTokens.revokedAt)));
    for (const token of tokens) await revokeIntegrationToken(tx, token.id);
  }
  await recordAudit(tx, {
    action: "repository.removed",
    targetType: "repository",
    targetId: repositoryId,
    projectId,
    before: { provider: row.provider, external_id: row.externalId, default_branch: row.defaultBranch },
    after: { integrations_paused: integrations.length },
  });
  return true;
}
