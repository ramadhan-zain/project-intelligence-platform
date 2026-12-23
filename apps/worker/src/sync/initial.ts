// Initial synchronization (T-052, FR-3.15, FR-3.7): a newly connected repository is read at the head of its
// default branch: `.project-sync.yaml`, tasks, documents, decisions, recent commits and open pull requests.
// Tasks go through the event processor as `task.created` events, so the authority rules, versions and sync
// results are those of the push path; documents and decisions are upserted on their source keys and skipped
// when their blob sha is the stored one; commits and pull requests are inserted when new (OQ-125–OQ-129).
// The whole sync is one tenant transaction: it lands complete or not at all. No step calls an LLM (NFR-3).
import { type CanonicalDocument, type ProjectSyncConfig, parseProjectSyncConfig } from "@pip/contracts";
import {
  getSyncTarget,
  insertSyncedCommits,
  insertSyncedPullRequests,
  knownDecisionBlobs,
  knownDocumentBlobs,
  markEventsEnqueued,
  markSynchronized,
  type NewProjectEvent,
  recordEvents,
  type SyncedDocument,
  type SyncResultValue,
  type SyncTarget,
  type TenantTransaction,
  type UpsertResult,
  upsertSyncedDecision,
  upsertSyncedDocument,
} from "@pip/db";
import { parse as parseYaml } from "yaml";
import { type DiscoveredDecision, discoverDecisions } from "../adapters/decisions/index.js";
import { discoverDocuments, type TaskSourceCandidate } from "../adapters/docs-discovery/index.js";
import { parseMarkdownTasks } from "../adapters/markdown-tasks/index.js";
import { processEvent } from "../processors/events.js";
import { isUuid, type JobHandler, JobRefusedError, type TenantJobData } from "../runtime/index.js";
import type { ReaderFactory, RepositoryFile, RepositoryReader } from "./reader.js";

export const CONFIG_FILE = ".project-sync.yaml";
/** Recent activity an initial sync imports (OQ-127). */
export const INITIAL_ACTIVITY = { commitDays: 30, commitLimit: 100 } as const;

/** What a `sync` job carries (ARCHITECTURE.md §2, OQ-129). */
export interface SyncJobData extends TenantJobData {
  kind: "initial";
  integration_id: string;
}

/** One problem the sync met, by the part that reported it; kept by T-054 (OQ-128). */
export interface SyncDiagnostic {
  area: "configuration" | "tasks" | "documents" | "decisions";
  code: string;
  severity: "error" | "warning";
  path: string;
  line?: number;
  message: string;
}

type Tally = Record<UpsertResult, number>;

export interface InitialSyncReport {
  integration_id: string;
  commit_sha: string;
  /** Sync result of each task event stored; `duplicate` = an event of an unchanged file, already applied. */
  tasks: Record<SyncResultValue | "duplicate", number>;
  documents: Tally;
  decisions: Tally;
  commits: number;
  pull_requests: number;
  /** Task files found by convention while no task source is configured (FR-3.14). */
  task_sources: TaskSourceCandidate[];
  diagnostics: SyncDiagnostic[];
}

const tally = (): Tally => ({ created: 0, updated: 0, unchanged: 0 });

/** Runs the initial sync of `target` through `reader` in `tx`; `now` is the sync's time. */
export async function runInitialSync(
  tx: TenantTransaction,
  target: SyncTarget,
  reader: RepositoryReader,
  now: Date = new Date(),
): Promise<InitialSyncReport> {
  const branch = target.repository.defaultBranch;
  const head = await reader.headCommit(branch);
  const files = await reader.listFiles(head.sha);
  const read = (path: string) => reader.readFile(head.sha, path);
  const report: InitialSyncReport = {
    integration_id: target.integrationId,
    commit_sha: head.sha,
    tasks: { applied: 0, skipped: 0, conflict: 0, failed: 0, duplicate: 0 },
    documents: tally(),
    decisions: tally(),
    commits: 0,
    pull_requests: 0,
    task_sources: [],
    diagnostics: [],
  };

  const config = await readConfig(files, read, report.diagnostics);
  await syncTasks(tx, target, config, head, files, read, report);
  await syncDocuments(tx, target, config, head, files, read, report);
  await syncDecisions(tx, target, config, head, files, read, report);

  if (config?.activity?.include_commits !== false) {
    const since = new Date(now.getTime() - INITIAL_ACTIVITY.commitDays * 86_400_000);
    const commits = await reader.listCommits(branch, { since, limit: INITIAL_ACTIVITY.commitLimit });
    report.commits = await insertSyncedCommits(
      tx,
      target,
      commits.map((c) => ({
        sha: c.sha,
        message: c.message,
        authorName: c.author_name,
        authorEmail: c.author_email ?? null,
        authorLogin: c.author_login ?? null,
        committedAt: new Date(c.committed_at),
        branch,
        changedFiles: c.changed_files ?? [],
        url: c.url ?? null,
      })),
    );
  }
  if (config?.activity?.include_pull_requests !== false) {
    const pulls = await reader.listOpenPullRequests();
    report.pull_requests = await insertSyncedPullRequests(
      tx,
      target,
      pulls.map((pr) => ({
        number: pr.number,
        title: pr.title,
        body: pr.body ?? "",
        headBranch: pr.head_branch,
        baseBranch: pr.base_branch,
        headSha: pr.head_sha ?? null,
        authorName: pr.author_name ?? null,
        authorLogin: pr.author_login ?? null,
        url: pr.url,
        openedAt: new Date(pr.created_at),
      })),
    );
  }

  await markSynchronized(tx, target, now);
  return report;
}

/** `.project-sync.yaml` at the commit, or undefined when it is absent or invalid (then conventions apply, FR-3.4). */
async function readConfig(
  files: readonly RepositoryFile[],
  read: (path: string) => Promise<string>,
  diagnostics: SyncDiagnostic[],
): Promise<ProjectSyncConfig | undefined> {
  if (!files.some((f) => f.path === CONFIG_FILE)) return undefined;
  const problem = (code: string, path: string, message: string) => {
    diagnostics.push({ area: "configuration", code, severity: "error", path, message });
    return undefined;
  };
  let value: unknown;
  try {
    value = parseYaml(await read(CONFIG_FILE));
  } catch (error) {
    return problem("invalid_config", CONFIG_FILE, error instanceof Error ? error.message : String(error));
  }
  const parsed = parseProjectSyncConfig(value);
  if (parsed.success) return parsed.data;
  for (const issue of parsed.issues)
    problem("invalid_config", `${CONFIG_FILE}: ${issue.path}`, issue.message);
  return undefined;
}

async function syncTasks(
  tx: TenantTransaction,
  target: SyncTarget,
  config: ProjectSyncConfig | undefined,
  head: { sha: string; committed_at: string },
  files: readonly RepositoryFile[],
  read: (path: string) => Promise<string>,
  report: InitialSyncReport,
): Promise<void> {
  const tasks = config?.tasks;
  if (!tasks?.source || tasks.source === "none") return;
  const problem = (code: string, severity: "error" | "warning", path: string, message: string) =>
    report.diagnostics.push({ area: "tasks", code, severity, path, message });
  if (tasks.source !== "markdown") {
    problem(
      "unsupported_task_source",
      "warning",
      CONFIG_FILE,
      `tasks.source ${tasks.source} is not read yet`,
    );
    return;
  }
  const path = (tasks.path ?? "").replace(/^\.\//, "");
  const file = files.find((f) => f.path === path);
  if (!file) {
    problem("source_not_found", "error", path, "tasks.path names no file at this commit");
    return;
  }
  let content: string;
  try {
    content = await read(path);
  } catch (error) {
    problem("unreadable", "error", path, error instanceof Error ? error.message : String(error));
    return;
  }
  const parsed = parseMarkdownTasks({
    path,
    content,
    mapping: { ...tasks.mapping, id_pattern: tasks.mapping?.id_pattern ?? "" },
    updatedAt: head.committed_at,
  });
  for (const d of parsed.diagnostics) report.diagnostics.push({ area: "tasks", ...d });
  if (parsed.tasks.length === 0) return;

  // One event per task, keyed by the file's blob: an unchanged file yields duplicates, not new events.
  const events: NewProjectEvent[] = parsed.tasks.map((task) => ({
    organizationId: target.organizationId,
    projectId: target.projectId,
    repositoryId: target.repository.id,
    integrationId: target.integrationId,
    eventType: "task.created",
    schemaVersion: 1,
    sourceType: "repository_adapter",
    sourceName: target.adapterType,
    adapterVersion: target.adapterVersion,
    entityType: "task",
    entityExternalId: task.external_id,
    externalEventId: `initial:${file.blob_sha}:${task.external_id}`,
    occurredAt: new Date(head.committed_at),
    sequence: null,
    payload: task,
    rawText: JSON.stringify(task),
  }));
  const { stored, duplicates } = await recordEvents(tx, events);
  report.tasks.duplicate = duplicates.length;
  // Processed here, in this transaction, so they are never queued as well.
  await markEventsEnqueued(
    tx,
    stored.map((e) => e.id),
  );
  for (const event of stored) {
    const outcome = await processEvent(tx, event);
    report.tasks[outcome.result] += 1;
  }
}

async function syncDocuments(
  tx: TenantTransaction,
  target: SyncTarget,
  config: ProjectSyncConfig | undefined,
  head: { sha: string; committed_at: string },
  files: readonly RepositoryFile[],
  read: (path: string) => Promise<string>,
  report: InitialSyncReport,
): Promise<void> {
  const found = await discoverDocuments({
    repositoryId: target.repository.id,
    branch: target.repository.defaultBranch,
    commitSha: head.sha,
    updatedAt: head.committed_at,
    files,
    documentation: config?.documentation,
    tasks: config?.tasks,
    known: await knownDocumentBlobs(tx, target.integrationId),
    read,
  });
  for (const d of found.diagnostics) report.diagnostics.push({ area: "documents", ...d });
  report.task_sources = found.task_sources;
  report.documents.unchanged += found.unchanged.length;
  for (const document of found.documents) {
    report.documents[await upsertSyncedDocument(tx, target, toSyncedDocument(document))] += 1;
  }
}

function toSyncedDocument(d: CanonicalDocument): SyncedDocument {
  return {
    externalId: d.external_id,
    title: d.title,
    type: d.type,
    format: d.format,
    content: d.content,
    sourcePath: d.source.path,
    sourceBranch: d.source.branch,
    sourceCommit: d.source.commit_sha,
    sourceReference: d.source.path,
    sourceUpdatedAt: new Date(d.updated_at),
    metadata: d.metadata ?? {},
  };
}

async function syncDecisions(
  tx: TenantTransaction,
  target: SyncTarget,
  config: ProjectSyncConfig | undefined,
  head: { sha: string },
  files: readonly RepositoryFile[],
  read: (path: string) => Promise<string>,
  report: InitialSyncReport,
): Promise<void> {
  const found = await discoverDecisions({
    commitSha: head.sha,
    files,
    path: config?.decisions?.path,
    known: await knownDecisionBlobs(tx, target.integrationId),
    read,
  });
  for (const d of found.diagnostics) report.diagnostics.push({ area: "decisions", ...d });
  report.decisions.unchanged += found.unchanged.length;
  for (const decision of found.decisions) {
    report.decisions[await upsertSyncedDecision(tx, target, toSyncedDecision(decision))] += 1;
  }
}

function toSyncedDecision(d: DiscoveredDecision) {
  return {
    externalId: d.external_id,
    title: d.title,
    context: d.context,
    decision: d.decision,
    consequences: d.consequences,
    authorName: d.author_name ?? null,
    sourcePath: d.source.path ?? d.external_id,
    sourceReference: d.source.reference,
    sourceCommit: d.commit_sha,
    blobSha: d.blob_sha,
  };
}

/**
 * The `sync` queue handler (OQ-129): refuses a job without a known integration of its organization, leaves a
 * paused integration alone, and otherwise runs the initial sync through the reader of the repository's provider.
 */
export function createSyncJobHandler(
  readerFor: ReaderFactory,
  log: (entry: Record<string, unknown>) => void = (entry) => console.log(JSON.stringify(entry)),
): JobHandler<SyncJobData> {
  return async ({ job, tx }) => {
    if (job.data.kind !== "initial")
      throw new JobRefusedError(`job refused: unknown sync kind ${job.data.kind}`);
    if (!isUuid(job.data.integration_id)) {
      throw new JobRefusedError("job refused: integration_id is missing or not a UUID");
    }
    const target = await getSyncTarget(tx, job.data.integration_id);
    if (!target) throw new JobRefusedError(`job refused: integration ${job.data.integration_id} not found`);
    if (target.status === "paused") return { skipped: "integration_paused" };

    const reader = await readerFor({
      provider: target.repository.provider,
      externalId: target.repository.externalId,
      url: target.repository.url,
      integrationId: target.integrationId,
    });
    const report = await runInitialSync(tx, target, reader);
    log({
      msg: "initial sync finished",
      integration_id: report.integration_id,
      commit_sha: report.commit_sha,
      tasks: report.tasks,
      documents: report.documents,
      decisions: report.decisions,
      commits: report.commits,
      pull_requests: report.pull_requests,
      diagnostics: report.diagnostics.length,
    });
    return report;
  };
}
