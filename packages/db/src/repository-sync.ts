// What a pull synchronization reads and writes (T-052, FR-3.15, FR-3.7; OQ-125–OQ-129): the integration it runs
// for, the blob sha stored with each synchronized document and decision, upserts of documents, decisions,
// commits and pull requests on their source keys, and the status a finished sync leaves. Tasks are not written
// here: they go through the event processor (OQ-129).
import { isDeepStrictEqual } from "node:util";
import { and, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { createDocument, type DocumentPatch, updateDocument } from "./documents.js";
import type { IntegrationStatus, RepositoryProvider } from "./repositories.js";
import { documents, technicalDecisions } from "./schema/documents.js";
import { commits, pullRequestStatusHistory, pullRequests } from "./schema/git.js";
import { tasks } from "./schema/tasks.js";
import { repositories, repositoryIntegrations } from "./schema/tenancy.js";
import type { TenantTransaction } from "./tenant.js";

/** The integration a sync runs for, with its repository. */
export interface SyncTarget {
  organizationId: string;
  projectId: string;
  integrationId: string;
  adapterType: string;
  adapterVersion: string;
  status: IntegrationStatus;
  configuration: unknown;
  repository: {
    id: string;
    provider: RepositoryProvider;
    /** GitHub `owner/name`. */
    externalId: string;
    url: string;
    defaultBranch: string;
  };
}

/** The integration and its repository, or null when the current organization has no such integration. */
export async function getSyncTarget(
  tx: TenantTransaction,
  integrationId: string,
): Promise<SyncTarget | null> {
  const [row] = await tx
    .select({
      organizationId: repositoryIntegrations.organizationId,
      projectId: repositoryIntegrations.projectId,
      integrationId: repositoryIntegrations.id,
      adapterType: repositoryIntegrations.adapterType,
      adapterVersion: repositoryIntegrations.adapterVersion,
      status: repositoryIntegrations.status,
      configuration: repositoryIntegrations.configuration,
      repositoryId: repositories.id,
      provider: repositories.provider,
      externalId: repositories.externalId,
      url: repositories.url,
      defaultBranch: repositories.defaultBranch,
    })
    .from(repositoryIntegrations)
    .innerJoin(repositories, eq(repositories.id, repositoryIntegrations.repositoryId))
    .where(eq(repositoryIntegrations.id, integrationId));
  if (!row) return null;
  return {
    organizationId: row.organizationId,
    projectId: row.projectId,
    integrationId: row.integrationId,
    adapterType: row.adapterType,
    adapterVersion: row.adapterVersion,
    status: row.status as IntegrationStatus,
    configuration: row.configuration,
    repository: {
      id: row.repositoryId,
      provider: row.provider as RepositoryProvider,
      externalId: row.externalId,
      url: row.url,
      defaultBranch: row.defaultBranch,
    },
  };
}

/**
 * Path → blob sha of each document the integration synchronized, deleted ones included: a document deleted on
 * the platform is not read again while its file is unchanged (OQ-121).
 */
export async function knownDocumentBlobs(
  tx: TenantTransaction,
  integrationId: string,
): Promise<Record<string, string>> {
  const rows = await tx
    .select({ path: documents.externalId, blobSha: sql<string | null>`${documents.metadata} ->> 'blob_sha'` })
    .from(documents)
    .where(eq(documents.integrationId, integrationId));
  return blobMap(rows);
}

/** Path → blob sha of each decision the integration synchronized (OQ-122). */
export async function knownDecisionBlobs(
  tx: TenantTransaction,
  integrationId: string,
): Promise<Record<string, string>> {
  const rows = await tx
    .select({ path: technicalDecisions.externalId, blobSha: technicalDecisions.blobSha })
    .from(technicalDecisions)
    .where(eq(technicalDecisions.integrationId, integrationId));
  return blobMap(rows);
}

function blobMap(rows: { path: string | null; blobSha: string | null }[]): Record<string, string> {
  const known: Record<string, string> = {};
  for (const { path, blobSha } of rows) if (path && blobSha) known[path] = blobSha;
  return known;
}

export type UpsertResult = "created" | "updated" | "unchanged";

/** A document as a repository adapter yields it, in column names (`origin = repository`, OQ-045). */
export interface SyncedDocument extends Omit<DocumentPatch, "visibility" | "generator"> {
  externalId: string;
  title: string;
  sourcePath: string;
  sourceReference: string;
}

/**
 * Creates the integration's document with this external id, or updates it through `updateDocument` so a
 * change writes its version row (FR-11.4). A document deleted on the platform stays deleted.
 */
export async function upsertSyncedDocument(
  tx: TenantTransaction,
  target: SyncTarget,
  document: SyncedDocument,
): Promise<UpsertResult> {
  const [current] = await tx
    .select({ id: documents.id, version: documents.version, deletedAt: documents.deletedAt })
    .from(documents)
    .where(
      and(
        eq(documents.projectId, target.projectId),
        eq(documents.integrationId, target.integrationId),
        eq(documents.externalId, document.externalId),
      ),
    );
  if (!current) {
    const { externalId, ...fields } = document;
    await createDocument(tx, {
      ...fields,
      organizationId: target.organizationId,
      projectId: target.projectId,
      repositoryId: target.repository.id,
      integrationId: target.integrationId,
      externalId,
      origin: "repository",
    });
    return "created";
  }
  if (current.deletedAt) return "unchanged";
  const { externalId: _, ...patch } = document;
  const updated = await updateDocument(tx, current.id, patch);
  return updated && updated.version !== current.version ? "updated" : "unchanged";
}

/** A decision as the decisions adapter yields it, in column names. */
export interface SyncedDecision {
  externalId: string;
  title: string;
  context: string;
  decision: string;
  consequences: string;
  authorName: string | null;
  sourcePath: string;
  sourceReference: string;
  /** Left out when the file is the stored one: the decision keeps the commit it was read at. */
  sourceCommit?: string;
  blobSha: string;
}

const DECISION_FIELDS = [
  "title",
  "context",
  "decision",
  "consequences",
  "authorName",
  "sourcePath",
  "sourceReference",
  "sourceCommit",
  "blobSha",
] as const satisfies readonly (keyof SyncedDecision)[];

/**
 * Creates or updates the integration's decision with this external id; a decision that is the same is left alone.
 * A field left out keeps its stored value.
 */
export async function upsertSyncedDecision(
  tx: TenantTransaction,
  target: SyncTarget,
  decision: SyncedDecision,
): Promise<UpsertResult> {
  const [current] = await tx
    .select()
    .from(technicalDecisions)
    .where(
      and(
        eq(technicalDecisions.projectId, target.projectId),
        eq(technicalDecisions.integrationId, target.integrationId),
        eq(technicalDecisions.externalId, decision.externalId),
      ),
    )
    .for("update");
  if (!current) {
    await tx.insert(technicalDecisions).values({
      ...decision,
      organizationId: target.organizationId,
      projectId: target.projectId,
      repositoryId: target.repository.id,
      integrationId: target.integrationId,
      origin: "repository",
      authorId: null,
    });
    return "created";
  }
  const changed = DECISION_FIELDS.filter(
    (f) => decision[f] !== undefined && !isDeepStrictEqual(decision[f], current[f]),
  );
  if (changed.length === 0) return "unchanged";
  await tx
    .update(technicalDecisions)
    .set(Object.fromEntries(changed.map((f) => [f, decision[f]])))
    .where(eq(technicalDecisions.id, current.id));
  return "updated";
}

/** A commit as the provider reports it (FR-4.8). */
export interface SyncedCommit {
  sha: string;
  message: string;
  authorName: string;
  authorEmail?: string | null;
  authorLogin?: string | null;
  committedAt: Date;
  branch?: string | null;
  changedFiles?: string[];
  url?: string | null;
}

/** Stores the commits the repository does not have yet; a known commit is never changed. Returns the new ones' ids. */
export async function insertSyncedCommits(
  tx: TenantTransaction,
  target: SyncTarget,
  items: SyncedCommit[],
): Promise<string[]> {
  if (items.length === 0) return [];
  const inserted = await tx
    .insert(commits)
    .values(
      items.map((c) => ({
        ...c,
        organizationId: target.organizationId,
        projectId: target.projectId,
        repositoryId: target.repository.id,
      })),
    )
    .onConflictDoNothing({ target: [commits.repositoryId, commits.sha] })
    .returning({ id: commits.id });
  return inserted.map((c) => c.id);
}

/** An open pull request as the provider reports it (FR-2.7). */
export interface SyncedPullRequest {
  number: number;
  title: string;
  body?: string;
  headBranch: string;
  baseBranch: string;
  headSha?: string | null;
  authorName?: string | null;
  authorLogin?: string | null;
  url: string;
  openedAt: Date;
}

/**
 * Stores the open pull requests the repository does not have yet, each with an `opened` history row. A known
 * pull request is left to its webhook events (T-042), which carry its later state. Returns the new ones' ids.
 */
export async function insertSyncedPullRequests(
  tx: TenantTransaction,
  target: SyncTarget,
  items: SyncedPullRequest[],
): Promise<string[]> {
  if (items.length === 0) return [];
  const inserted = await tx
    .insert(pullRequests)
    .values(
      items.map(({ openedAt: _, ...pr }) => ({
        ...pr,
        organizationId: target.organizationId,
        projectId: target.projectId,
        repositoryId: target.repository.id,
        status: "open",
      })),
    )
    .onConflictDoNothing({ target: [pullRequests.repositoryId, pullRequests.number] })
    .returning({ id: pullRequests.id, number: pullRequests.number });
  if (inserted.length === 0) return [];
  const openedAt = new Map(items.map((pr) => [pr.number, pr.openedAt]));
  await tx.insert(pullRequestStatusHistory).values(
    inserted.map((pr) => ({
      organizationId: target.organizationId,
      projectId: target.projectId,
      pullRequestId: pr.id,
      action: "opened",
      status: "open",
      occurredAt: openedAt.get(pr.number) ?? new Date(),
    })),
  );
  return inserted.map((pr) => pr.id);
}

/**
 * A finished sync (OQ-125): the integration and its repository become `active`, and the repository's
 * `last_synced_at` the time given. A paused integration stays paused. The integration records the adapter
 * version that ran (FR-3.18, OQ-134).
 */
export async function markSynchronized(
  tx: TenantTransaction,
  target: SyncTarget,
  at: Date,
  adapterVersion: string = target.adapterVersion,
): Promise<void> {
  const status = target.status === "paused" ? "paused" : "active";
  await tx
    .update(repositoryIntegrations)
    .set({ status, adapterVersion })
    .where(eq(repositoryIntegrations.id, target.integrationId));
  await tx
    .update(repositories)
    .set({ integrationStatus: status, lastSyncedAt: at })
    .where(eq(repositories.id, target.repository.id));
}

/** External ids of the integration's tasks that are not `cancelled`: what a full resync may find gone (OQ-131). */
export async function openSyncedTaskIds(tx: TenantTransaction, integrationId: string): Promise<string[]> {
  const rows = await tx
    .select({ externalId: tasks.externalId })
    .from(tasks)
    .where(
      and(eq(tasks.integrationId, integrationId), ne(tasks.status, "cancelled"), isNotNull(tasks.externalId)),
    )
    .orderBy(tasks.externalId);
  return rows.flatMap((r) => (r.externalId ? [r.externalId] : []));
}

const REMOVABLE = { documents, decisions: technicalDecisions } as const;

/**
 * Where a full resync found the integration's documents or decisions (OQ-131): `removed` paths get
 * `source_removed_at = at` unless they have it already; `present` paths lose it. Nothing is deleted. Returns how
 * many rows were marked and cleared.
 */
export async function markSourcePresence(
  tx: TenantTransaction,
  integrationId: string,
  kind: keyof typeof REMOVABLE,
  paths: { removed: readonly string[]; present: readonly string[] },
  at: Date,
): Promise<{ marked: number; cleared: number }> {
  const table = REMOVABLE[kind];
  const update = async (ids: readonly string[], value: Date | null) => {
    if (ids.length === 0) return 0;
    const rows = await tx
      .update(table)
      .set({ sourceRemovedAt: value })
      .where(
        and(
          eq(table.integrationId, integrationId),
          inArray(table.externalId, [...ids]),
          value ? isNull(table.sourceRemovedAt) : isNotNull(table.sourceRemovedAt),
        ),
      )
      .returning({ id: table.id });
    return rows.length;
  };
  return { marked: await update(paths.removed, at), cleared: await update(paths.present, null) };
}
