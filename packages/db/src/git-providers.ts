// Repositories and integrations of a Git provider, whatever the provider (FR-4.10, T-095, OQ-173). A webhook
// names a repository by its provider id before any organization is known: `findProviderRepositories` looks it up
// across organizations (verified callers only). Connecting runs in the repository's organization and is audited
// (OQ-030, OQ-080). A provider's integration has the provider's name as its adapter type (`github`, `gitlab`).

import { BUILT_IN_ADAPTER_VERSION, type IntegrationMode } from "@pip/contracts";
import { and, eq, ne, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import type { IntegrationStatus, RepositoryProvider } from "./repositories.js";
import { repositories, repositoryIntegrations } from "./schema/tenancy.js";
import type { TenantTransaction } from "./tenant.js";
import type { Database } from "./types.js";

export interface ProviderRepositoryMatch {
  organizationId: string;
  projectId: string;
  repositoryId: string;
  defaultBranch: string;
  /** The repository's provider integration, or null before it is connected. */
  integrationId: string | null;
  integrationStatus: IntegrationStatus | null;
  syncMode: IntegrationMode | null;
}

/**
 * Every registered, not removed repository of `provider` whose external id is `externalId` (any case), in any
 * organization, with the provider's integration of it when there is one.
 */
export async function findProviderRepositories(
  db: Database,
  provider: RepositoryProvider,
  externalId: string,
): Promise<ProviderRepositoryMatch[]> {
  const rows = await db.execute(
    sql`select * from app.find_provider_repositories(${provider}, ${externalId})`,
  );
  return (rows as unknown as Record<string, string | null>[]).map((r) => ({
    organizationId: r.organization_id as string,
    projectId: r.project_id as string,
    repositoryId: r.repository_id as string,
    defaultBranch: r.default_branch as string,
    integrationId: r.integration_id ?? null,
    integrationStatus: r.integration_status as IntegrationStatus | null,
    syncMode: r.sync_mode as IntegrationMode | null,
  }));
}

/**
 * Connects the repository to its provider: creates the provider's integration (adapter type `provider`, hybrid,
 * `pending` until the initial sync), or brings back a disconnected (paused) one; audited `integration.created`
 * with `audit` added. A connected one is left as it is (a repeated event changes nothing): `created` is false.
 */
export async function connectProviderIntegration(
  tx: TenantTransaction,
  ref: { projectId: string; repositoryId: string },
  provider: RepositoryProvider,
  configuration: Record<string, unknown>,
  audit: Record<string, unknown> = {},
): Promise<{ integrationId: string; created: boolean }> {
  const [existing] = await tx
    .select({ id: repositoryIntegrations.id, status: repositoryIntegrations.status })
    .from(repositoryIntegrations)
    .where(
      and(
        eq(repositoryIntegrations.repositoryId, ref.repositoryId),
        eq(repositoryIntegrations.adapterType, provider),
      ),
    )
    .for("update");
  if (existing && existing.status !== "paused") return { integrationId: existing.id, created: false };

  let integrationId: string;
  if (existing) {
    integrationId = existing.id;
    await tx
      .update(repositoryIntegrations)
      .set({ status: "pending", configuration, updatedAt: new Date() })
      .where(eq(repositoryIntegrations.id, integrationId));
  } else {
    const [row] = await tx
      .insert(repositoryIntegrations)
      .values({
        organizationId: sql`app.current_org_id()`,
        projectId: ref.projectId,
        repositoryId: ref.repositoryId,
        adapterType: provider,
        adapterVersion: BUILT_IN_ADAPTER_VERSION,
        configuration,
        syncMode: "hybrid",
        status: "pending",
      })
      .returning({ id: repositoryIntegrations.id });
    if (!row) throw new Error("integration insert returned no row");
    integrationId = row.id;
  }
  await tx
    .update(repositories)
    .set({ integrationStatus: "pending", updatedAt: new Date() })
    .where(and(eq(repositories.id, ref.repositoryId), ne(repositories.integrationStatus, "active")));
  await recordAudit(tx, {
    action: "integration.created",
    targetType: "integration",
    targetId: integrationId,
    projectId: ref.projectId,
    after: {
      repository_id: ref.repositoryId,
      adapter_type: provider,
      sync_mode: "hybrid",
      ...audit,
      reconnected: existing !== undefined,
    },
  });
  return { integrationId, created: true };
}
