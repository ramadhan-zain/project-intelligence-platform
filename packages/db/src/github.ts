// GitHub App connections (T-040, FR-4.1, FR-4.2, OQ-138). A webhook names a repository by full name before any
// organization is known: `findGithubRepositories` looks it up across organizations (signature-verified callers
// only). Connecting and disconnecting then run in the repository's organization and are audited (OQ-030, OQ-080).
import { BUILT_IN_ADAPTER_VERSION, type IntegrationMode } from "@pip/contracts";
import { and, eq, ne, sql } from "drizzle-orm";
import { recordAudit } from "./audit.js";
import type { IntegrationStatus } from "./repositories.js";
import { repositories, repositoryIntegrations } from "./schema/tenancy.js";
import type { TenantTransaction } from "./tenant.js";
import type { Database } from "./types.js";

/** The adapter type of the integration a GitHub App installation creates. */
export const GITHUB_ADAPTER_TYPE = "github";

export interface GithubRepositoryMatch {
  organizationId: string;
  projectId: string;
  repositoryId: string;
  defaultBranch: string;
  /** The repository's GitHub integration, or null before the App is installed on it. */
  integrationId: string | null;
  integrationStatus: IntegrationStatus | null;
  syncMode: IntegrationMode | null;
}

/** Every registered, not removed GitHub repository named `fullName` (`owner/name`, any case), in any organization. */
export async function findGithubRepositories(
  db: Database,
  fullName: string,
): Promise<GithubRepositoryMatch[]> {
  const rows = await db.execute(sql`select * from app.find_github_repositories(${fullName})`);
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

/** What the integration's configuration records of the installation (non-secret). */
export interface GithubInstallation {
  installationId: number;
  /** GitHub's numeric repository id. */
  githubRepositoryId: number;
  /** The account the App is installed on. */
  account: string | null;
}

/**
 * Connects the repository to the GitHub App installation: creates its `github` integration (hybrid, `pending` until
 * the initial sync), or brings back a disconnected (paused) one; audited `integration.created`. A connected one is
 * left as it is (a redelivered event changes nothing): `created` is false.
 */
export async function connectGithubIntegration(
  tx: TenantTransaction,
  ref: { projectId: string; repositoryId: string },
  installation: GithubInstallation,
): Promise<{ integrationId: string; created: boolean }> {
  const configuration = {
    github: {
      installation_id: installation.installationId,
      repository_id: installation.githubRepositoryId,
      account: installation.account,
    },
  };
  const [existing] = await tx
    .select({ id: repositoryIntegrations.id, status: repositoryIntegrations.status })
    .from(repositoryIntegrations)
    .where(
      and(
        eq(repositoryIntegrations.repositoryId, ref.repositoryId),
        eq(repositoryIntegrations.adapterType, GITHUB_ADAPTER_TYPE),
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
        adapterType: GITHUB_ADAPTER_TYPE,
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
      adapter_type: GITHUB_ADAPTER_TYPE,
      sync_mode: "hybrid",
      installation_id: installation.installationId,
      reconnected: existing !== undefined,
    },
  });
  return { integrationId, created: true };
}

/**
 * The App no longer reaches the repository (removed from the installation, or uninstalled): its `github` integration
 * is paused, not deleted, so its synchronized records keep their source; audited `integration.deleted`. The
 * repository is `paused` when no other integration of it runs. False when it was not connected.
 */
export async function disconnectGithubIntegration(
  tx: TenantTransaction,
  integrationId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({
      projectId: repositoryIntegrations.projectId,
      repositoryId: repositoryIntegrations.repositoryId,
      status: repositoryIntegrations.status,
      configuration: repositoryIntegrations.configuration,
    })
    .from(repositoryIntegrations)
    .where(and(eq(repositoryIntegrations.id, integrationId), ne(repositoryIntegrations.status, "paused")))
    .for("update");
  if (!row) return false;
  await tx
    .update(repositoryIntegrations)
    .set({ status: "paused", updatedAt: new Date() })
    .where(eq(repositoryIntegrations.id, integrationId));
  const [running] = await tx
    .select({ id: repositoryIntegrations.id })
    .from(repositoryIntegrations)
    .where(
      and(
        eq(repositoryIntegrations.repositoryId, row.repositoryId),
        ne(repositoryIntegrations.status, "paused"),
      ),
    );
  if (!running) {
    await tx
      .update(repositories)
      .set({ integrationStatus: "paused", updatedAt: new Date() })
      .where(eq(repositories.id, row.repositoryId));
  }
  const github = (row.configuration as { github?: { installation_id?: number } }).github;
  await recordAudit(tx, {
    action: "integration.deleted",
    targetType: "integration",
    targetId: integrationId,
    projectId: row.projectId,
    before: { repository_id: row.repositoryId, adapter_type: GITHUB_ADAPTER_TYPE, status: row.status },
    after: { status: "paused", installation_id: github?.installation_id ?? null },
  });
  return true;
}
