// Repositories of a project (T-033, FR-1.6, FR-1.7, OQ-075–OQ-077). Runs in the project's organization's tenant
// context and filters on `app.current_org_id()` explicitly. Registration is audited in its transaction (OQ-030).
import { and, asc, count, eq, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import { isUniqueViolation } from "./auth.js";
import { type INTEGRATION_STATUSES, type REPOSITORY_PROVIDERS, repositories } from "./schema/tenancy.js";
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

const inProject = (projectId: string) =>
  and(eq(repositories.organizationId, currentOrg), eq(repositories.projectId, projectId));

const repositoryColumns = {
  id: repositories.id,
  projectId: repositories.projectId,
  provider: sql<RepositoryProvider>`${repositories.provider}`,
  externalId: repositories.externalId,
  url: repositories.url,
  defaultBranch: repositories.defaultBranch,
  integrationStatus: sql<IntegrationStatus>`${repositories.integrationStatus}`,
  lastSyncedAt: repositories.lastSyncedAt,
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

/** The repository of the current organization with this id, or null. */
export async function getRepository(tx: TenantTransaction, repositoryId: string): Promise<Repository | null> {
  const [row] = await tx
    .select(repositoryColumns)
    .from(repositories)
    .where(and(eq(repositories.organizationId, currentOrg), eq(repositories.id, repositoryId)));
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
  const [existing] = await tx
    .select({ id: repositories.id })
    .from(repositories)
    .where(
      and(
        eq(repositories.organizationId, currentOrg),
        eq(repositories.provider, input.provider),
        sql`lower(${repositories.externalId}) = ${input.externalId.toLowerCase()}`,
      ),
    );
  if (existing) throw new RepositoryRegisteredError();

  let id: string;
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
