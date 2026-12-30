// Pull synchronization of one repository (T-052 initial, T-054 full, T-053 incremental; FR-3.15, FR-3.7, FR-3.16,
// FR-3.17): the repository is
// read at the head of its default branch: `.project-sync.yaml`, tasks, documents, decisions, recent commits and
// open pull requests. Tasks go through the event processor as `task.created` events, so the authority rules,
// versions and sync results are those of the push path; documents and decisions are upserted on their source keys;
// commits and pull requests are inserted when new (OQ-125–OQ-129).
//
// An initial sync skips files whose blob sha is the stored one. A full resync reads every file and marks what is
// gone from the source without deleting it (OQ-130, OQ-131). An incremental sync skips unchanged files like an
// initial one, reads the task file only when the compare with the last synced commit lists it, and marks what is
// gone like a full resync (OQ-139). Either way the run is stored with its counts and
// diagnostics (OQ-132), and the whole sync is one tenant transaction: it lands complete or not at all. No step
// calls an LLM (NFR-3).
import {
  BUILT_IN_ADAPTER_VERSION,
  type CanonicalDocument,
  type CanonicalTask,
  type ProjectSyncConfig,
  parseProjectSyncConfig,
  type SyncRunKind,
} from "@pip/contracts";
import {
  insertSyncedCommits,
  insertSyncedPullRequests,
  knownDecisionBlobs,
  knownDocumentBlobs,
  markEventsEnqueued,
  markSourcePresence,
  markSynchronized,
  type NewProjectEvent,
  openSyncedTaskIds,
  recordEvents,
  recordSyncRun,
  type SyncedDecision,
  type SyncedDocument,
  type SyncResultValue,
  type SyncTarget,
  setTaskIdPattern,
  setTaskSource,
  type TaskTrackerProvider,
  type TenantTransaction,
  type UpsertResult,
  upsertSyncedDecision,
  upsertSyncedDocument,
} from "@pip/db";
import { parse as parseYaml } from "yaml";
import { type DiscoveredDecision, discoverDecisions } from "../adapters/decisions/index.js";
import { discoverDocuments, type TaskSourceCandidate } from "../adapters/docs-discovery/index.js";
import { GITHUB_ISSUE_ID_PATTERN, issuesToTasks } from "../adapters/github-issues/index.js";
import { parseMarkdownTasks } from "../adapters/markdown-tasks/index.js";
import {
  type TrackerIssue,
  trackerIdPattern,
  trackerIssuesToTasks,
} from "../adapters/tracker-tasks/index.js";
import { processEvent } from "../processors/events.js";
import { linkGitItem } from "../processors/task-links.js";
import type { ReaderIssue, RepositoryFile, RepositoryReader } from "./reader.js";

export const CONFIG_FILE = ".project-sync.yaml";
/** Recent activity a sync imports (OQ-127). */
export const INITIAL_ACTIVITY = { commitDays: 30, commitLimit: 100 } as const;

/** One problem the sync met, by the part that reported it; kept with the run (OQ-128, OQ-132). */
export interface SyncDiagnostic {
  area: "configuration" | "tasks" | "documents" | "decisions";
  code: string;
  severity: "error" | "warning";
  path: string;
  line?: number;
  /** The task an entry diagnostic is about. */
  external_id?: string;
  message: string;
}

type Tally = Record<UpsertResult, number>;

export interface SyncReport {
  kind: SyncRunKind;
  integration_id: string;
  commit_sha: string;
  /** Version of the built-in adapters that ran (OQ-134). */
  adapter_version: string;
  /** Sync result of each task event stored; `duplicate` = an event already stored, not applied again. */
  tasks: Record<SyncResultValue | "duplicate", number>;
  documents: Tally;
  decisions: Tally;
  commits: number;
  pull_requests: number;
  /** Full resync only (OQ-131): tasks given a `task.deleted` event, documents and decisions marked removed. */
  removed?: { tasks: number; documents: number; decisions: number };
  /** Full resync only: documents and decisions whose removed mark was cleared because their file is back. */
  restored?: { documents: number; decisions: number };
  /** Task files found by convention while no task source is configured (FR-3.14). */
  task_sources: TaskSourceCandidate[];
  diagnostics: SyncDiagnostic[];
}

/** The report of an initial sync. */
export type InitialSyncReport = SyncReport;

const tally = (): Tally => ({ created: 0, updated: 0, unchanged: 0 });

/** Runs the initial sync of `target` through `reader` in `tx`; `now` is the sync's time. */
export function runInitialSync(
  tx: TenantTransaction,
  target: SyncTarget,
  reader: RepositoryReader,
  now: Date = new Date(),
): Promise<SyncReport> {
  return runRepositorySync(tx, target, reader, "initial", now);
}

/** What a step needs to know about the run. */
interface Run {
  kind: SyncRunKind;
  /** Incremental: paths that differ from the last synced commit; null when the provider could not tell. */
  changed: ReadonlySet<string> | null;
  target: SyncTarget;
  head: { sha: string; committed_at: string };
  files: readonly RepositoryFile[];
  read: (path: string) => Promise<string>;
  /** The repository's issues, when its provider has them (T-096). */
  issues?: () => Promise<ReaderIssue[]>;
  /** A Linear team's or Jira project's issues, when the worker can read the project's credentials (T-124). */
  trackerIssues?: (provider: TaskTrackerProvider, key: string) => Promise<TrackerIssue[] | null>;
  now: Date;
  report: SyncReport;
}

/** What an incremental run already knows when it calls `runRepositorySync`. */
export interface IncrementalInput {
  head: { sha: string; committed_at: string };
  changed: ReadonlySet<string> | null;
}

/** True when the run marks what is gone from the source (OQ-131, OQ-139). */
const marksRemovals = (kind: SyncRunKind) => kind === "full" || kind === "incremental";

/** Runs a sync of `kind` and stores it as a succeeded run (OQ-132). */
export async function runRepositorySync(
  tx: TenantTransaction,
  target: SyncTarget,
  reader: RepositoryReader,
  kind: SyncRunKind,
  now: Date = new Date(),
  incremental?: IncrementalInput,
): Promise<SyncReport> {
  const startedAt = new Date();
  const branch = target.repository.defaultBranch;
  const head = incremental?.head ?? (await reader.headCommit(branch));
  const files = await reader.listFiles(head.sha);
  const report: SyncReport = {
    kind,
    integration_id: target.integrationId,
    commit_sha: head.sha,
    adapter_version: BUILT_IN_ADAPTER_VERSION,
    tasks: { applied: 0, skipped: 0, conflict: 0, failed: 0, duplicate: 0 },
    documents: tally(),
    decisions: tally(),
    commits: 0,
    pull_requests: 0,
    ...(marksRemovals(kind)
      ? { removed: { tasks: 0, documents: 0, decisions: 0 }, restored: { documents: 0, decisions: 0 } }
      : {}),
    task_sources: [],
    diagnostics: [],
  };
  const run: Run = {
    kind,
    changed: incremental?.changed ?? null,
    target,
    head,
    files,
    read: (path) => reader.readFile(head.sha, path),
    ...(reader.listIssues ? { issues: () => (reader.listIssues as () => Promise<ReaderIssue[]>)() } : {}),
    ...(reader.listTrackerIssues ? { trackerIssues: reader.listTrackerIssues.bind(reader) } : {}),
    now,
    report,
  };

  const config = await readConfig(files, run.read, report.diagnostics);
  // The id pattern links Git activity to this source's tasks (T-043); an invalid configuration keeps the last one.
  if (config || !files.some((f) => f.path === CONFIG_FILE)) {
    const source = config?.tasks;
    const pattern =
      source?.source === "markdown"
        ? (source.mapping?.id_pattern ?? null)
        : source?.source === "github_issues"
          ? GITHUB_ISSUE_ID_PATTERN
          : source?.source === "linear" && source.linear
            ? trackerIdPattern(source.linear.team)
            : source?.source === "jira" && source.jira
              ? trackerIdPattern(source.jira.project)
              : null;
    await setTaskIdPattern(tx, target.integrationId, pattern);
    // An incremental sync with an unchanged head still reads a tracker (it changes without a commit).
    const tracker = source?.source === "linear" || source?.source === "jira" ? source.source : null;
    await setTaskSource(tx, target.integrationId, tracker);
  }
  await syncTasks(tx, run, config);
  await syncDocuments(tx, run, config);
  await syncDecisions(tx, run, config);

  if (config?.activity?.include_commits !== false) {
    const since = new Date(now.getTime() - INITIAL_ACTIVITY.commitDays * 86_400_000);
    const commits = await reader.listCommits(branch, { since, limit: INITIAL_ACTIVITY.commitLimit });
    const inserted = await insertSyncedCommits(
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
    for (const id of inserted) await linkGitItem(tx, "commit", id, now);
    report.commits = inserted.length;
  }
  if (config?.activity?.include_pull_requests !== false) {
    const pulls = await reader.listOpenPullRequests();
    const inserted = await insertSyncedPullRequests(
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
    for (const id of inserted) await linkGitItem(tx, "pull_request", id, now);
    report.pull_requests = inserted.length;
  }

  await markSynchronized(tx, target, now, BUILT_IN_ADAPTER_VERSION);
  await recordSyncRun(tx, {
    organizationId: target.organizationId,
    projectId: target.projectId,
    repositoryId: target.repository.id,
    integrationId: target.integrationId,
    kind,
    result: "succeeded",
    commitSha: head.sha,
    adapterVersion: BUILT_IN_ADAPTER_VERSION,
    startedAt,
    finishedAt: new Date(),
    counts: {
      tasks: report.tasks,
      documents: report.documents,
      decisions: report.decisions,
      commits: report.commits,
      pull_requests: report.pull_requests,
      ...(report.removed ? { removed: report.removed, restored: report.restored } : {}),
    },
    diagnostics: report.diagnostics,
    taskSources: report.task_sources,
  });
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

/** Stores `events` once each and applies the new ones here, in this transaction, so they are never queued too. */
async function applyEvents(tx: TenantTransaction, events: NewProjectEvent[], report: SyncReport) {
  const { stored, duplicates } = await recordEvents(tx, events);
  report.tasks.duplicate += duplicates.length;
  await markEventsEnqueued(
    tx,
    stored.map((e) => e.id),
  );
  for (const event of stored) {
    const outcome = await processEvent(tx, event);
    report.tasks[outcome.result] += 1;
  }
  return stored.length;
}

async function syncTasks(tx: TenantTransaction, run: Run, config: ProjectSyncConfig | undefined) {
  const { target, head, files, report } = run;
  const tasks = config?.tasks;
  if (!tasks?.source || tasks.source === "none") return;
  const problem = (code: string, severity: "error" | "warning", path: string, message: string) =>
    report.diagnostics.push({ area: "tasks", code, severity, path, message });
  if (tasks.source === "github_issues") return syncIssueTasks(tx, run, tasks.mapping?.status);
  if (tasks.source === "linear" && tasks.linear) {
    return syncTrackerTasks(tx, run, "linear", tasks.linear.team, tasks.mapping?.status);
  }
  if (tasks.source === "jira" && tasks.jira) {
    return syncTrackerTasks(tx, run, "jira", tasks.jira.project, tasks.mapping?.status);
  }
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
  // Incremental: an unchanged task file under an unchanged configuration has nothing new to offer (OQ-139).
  if (run.changed && !run.changed.has(path) && !run.changed.has(CONFIG_FILE)) return;
  let content: string;
  try {
    content = await run.read(path);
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

  // Initial: keyed by the file's blob, so an unchanged file yields duplicates. Full: keyed by the head commit, so
  // every task is offered again once per commit; one that did not change writes no version.
  const key = run.kind === "full" ? `full:${head.sha}` : `initial:${file.blob_sha}`;
  const event = (
    type: "task.created" | "task.deleted",
    externalId: string,
    payload: Record<string, unknown>,
    id: string,
  ): NewProjectEvent => ({
    organizationId: target.organizationId,
    projectId: target.projectId,
    repositoryId: target.repository.id,
    integrationId: target.integrationId,
    eventType: type,
    schemaVersion: 1,
    sourceType: "repository_adapter",
    sourceName: target.adapterType,
    adapterVersion: BUILT_IN_ADAPTER_VERSION,
    entityType: "task",
    entityExternalId: externalId,
    externalEventId: id,
    occurredAt: new Date(head.committed_at),
    sequence: null,
    payload,
    rawText: JSON.stringify(payload),
  });

  if (parsed.tasks.length > 0) {
    await applyEvents(
      tx,
      parsed.tasks.map((task) => event("task.created", task.external_id, task, `${key}:${task.external_id}`)),
      report,
    );
  }
  if (!marksRemovals(run.kind) || !report.removed) return;

  // A task is gone only when the file was read whole: a file-level error removes nothing, and an entry the
  // parser refused is still there (OQ-131).
  const fileLevelError = parsed.diagnostics.some(
    (d) => d.severity === "error" && d.external_id === undefined,
  );
  if (fileLevelError) return;
  const present = new Set([
    ...parsed.tasks.map((t) => t.external_id),
    ...parsed.diagnostics.flatMap((d) => (d.external_id === undefined ? [] : [d.external_id])),
  ]);
  const gone = (await openSyncedTaskIds(tx, target.integrationId)).filter((id) => !present.has(id));
  if (gone.length === 0) return;
  report.removed.tasks = await applyEvents(
    tx,
    gone.map((id) => event("task.deleted", id, {}, `${key}:${id}:deleted`)),
    report,
  );
}

/**
 * Tasks from the repository's issues (T-096, FR-13.1, OQ-174): every issue, open and closed, on every run, since
 * issues change without a commit. Each version of an issue is one event (`issue:<number>:<updated_at>`), so an
 * unchanged issue is a duplicate; an issue gone from the list (deleted, transferred) is a `task.deleted` on runs
 * that mark removals.
 */
async function syncIssueTasks(
  tx: TenantTransaction,
  run: Run,
  status: Readonly<Record<string, string>> | undefined,
) {
  const { report } = run;
  const problem = (code: string, severity: "error" | "warning", path: string, message: string) =>
    report.diagnostics.push({ area: "tasks", code, severity, path, message });
  if (!run.issues) {
    problem("unsupported_task_source", "warning", CONFIG_FILE, "this provider has no issues to read");
    return;
  }
  let issues: ReaderIssue[];
  try {
    issues = await run.issues();
  } catch (error) {
    problem("unreadable", "error", "issues", error instanceof Error ? error.message : String(error));
    return;
  }
  const parsed = issuesToTasks({ issues, ...(status ? { status } : {}) });
  await applySourceTasks(tx, run, parsed, new Set(issues.map((i) => `#${i.number}`)), "issue");
}

/**
 * Tasks from a Linear team or a Jira project (T-124, FR-13.1, OQ-188), read with the project's credentials on
 * every run, as issues are: each version of an issue is one event (`linear:<key>:<updated_at>`), and an issue gone
 * from the tracker is a `task.deleted` on runs that mark removals. Without credentials, or when the tracker cannot
 * be read, nothing is removed.
 */
async function syncTrackerTasks(
  tx: TenantTransaction,
  run: Run,
  provider: TaskTrackerProvider,
  key: string,
  status: Readonly<Record<string, string>> | undefined,
) {
  const { report } = run;
  const name = provider === "linear" ? "Linear" : "Jira";
  const problem = (code: string, path: string, message: string) =>
    report.diagnostics.push({ area: "tasks", code, severity: "error", path, message });
  if (!run.trackerIssues) {
    problem(
      "unsupported_task_source",
      CONFIG_FILE,
      `this worker reads no ${name} issues (no SECRETS_ENCRYPTION_KEY)`,
    );
    return;
  }
  let issues: TrackerIssue[] | null;
  try {
    issues = await run.trackerIssues(provider, key);
  } catch (error) {
    problem("unreadable", provider, error instanceof Error ? error.message : String(error));
    return;
  }
  if (issues === null) {
    problem("credentials_missing", provider, `the project has no ${name} credentials (task trackers)`);
    return;
  }
  const parsed = trackerIssuesToTasks(provider, issues, status);
  await applySourceTasks(tx, run, parsed, new Set(issues.map((i) => i.key)), provider);
}

/**
 * Applies the tasks an external task source yielded (GitHub issues, Linear, Jira): one `task.created` per version
 * (`<prefix>:<external id>:<updated_at>`), and a `task.deleted` for each open task of the integration not in
 * `present` on runs that mark removals (OQ-114). An invalid status mapping applies nothing.
 */
async function applySourceTasks(
  tx: TenantTransaction,
  run: Run,
  parsed: { tasks: CanonicalTask[]; diagnostics: Omit<SyncDiagnostic, "area">[] },
  present: ReadonlySet<string>,
  prefix: string,
) {
  const { target, report } = run;
  for (const d of parsed.diagnostics) report.diagnostics.push({ area: "tasks", ...d });
  if (parsed.diagnostics.some((d) => d.code === "invalid_mapping")) return;
  const event = (
    type: "task.created" | "task.deleted",
    externalId: string,
    payload: Record<string, unknown>,
    id: string,
    occurredAt: string,
  ): NewProjectEvent => ({
    organizationId: target.organizationId,
    projectId: target.projectId,
    repositoryId: target.repository.id,
    integrationId: target.integrationId,
    eventType: type,
    schemaVersion: 1,
    sourceType: "repository_adapter",
    sourceName: target.adapterType,
    adapterVersion: BUILT_IN_ADAPTER_VERSION,
    entityType: "task",
    entityExternalId: externalId,
    externalEventId: id,
    occurredAt: new Date(occurredAt),
    sequence: null,
    payload,
    rawText: JSON.stringify(payload),
  });
  if (parsed.tasks.length > 0) {
    await applyEvents(
      tx,
      parsed.tasks.map((task) =>
        event(
          "task.created",
          task.external_id,
          task,
          `${prefix}:${task.external_id}:${task.updated_at}`,
          task.updated_at,
        ),
      ),
      report,
    );
  }
  if (!marksRemovals(run.kind) || !report.removed) return;
  const gone = (await openSyncedTaskIds(tx, target.integrationId)).filter((id) => !present.has(id));
  if (gone.length === 0) return;
  const at = run.now.toISOString();
  report.removed.tasks = await applyEvents(
    tx,
    gone.map((id) => event("task.deleted", id, {}, `${prefix}:${id}:deleted:${at}`, at)),
    report,
  );
}

/**
 * What discovery is told is stored: on an initial sync the real blob shas, so unchanged files are skipped; on a
 * full resync the same paths with no blob, so every file is read again and missing ones are still reported.
 */
function knownFor(kind: SyncRunKind, stored: Record<string, string>): Record<string, string> {
  if (kind !== "full") return stored;
  return Object.fromEntries(Object.keys(stored).map((path) => [path, ""]));
}

async function syncDocuments(tx: TenantTransaction, run: Run, config: ProjectSyncConfig | undefined) {
  const { target, head, report } = run;
  const stored = await knownDocumentBlobs(tx, target.integrationId);
  const found = await discoverDocuments({
    repositoryId: target.repository.id,
    branch: target.repository.defaultBranch,
    commitSha: head.sha,
    updatedAt: head.committed_at,
    files: run.files,
    documentation: config?.documentation,
    tasks: config?.tasks,
    known: knownFor(run.kind, stored),
    read: run.read,
  });
  for (const d of found.diagnostics) report.diagnostics.push({ area: "documents", ...d });
  report.task_sources = found.task_sources;
  report.documents.unchanged += found.unchanged.length;
  for (const document of found.documents) {
    // A file read again only because this is a full resync keeps the commit it was read at: no new version.
    const same = stored[document.external_id] === document.metadata?.blob_sha;
    const synced = toSyncedDocument(document, same);
    report.documents[await upsertSyncedDocument(tx, target, synced)] += 1;
  }
  if (!marksRemovals(run.kind) || !report.removed || !report.restored) return;
  const marks = await markSourcePresence(
    tx,
    target.integrationId,
    "documents",
    { removed: found.removed, present: found.documents.map((d) => d.external_id) },
    run.now,
  );
  report.removed.documents = marks.marked;
  report.restored.documents = marks.cleared;
}

function toSyncedDocument(d: CanonicalDocument, sameBlob: boolean): SyncedDocument {
  return {
    externalId: d.external_id,
    title: d.title,
    type: d.type,
    format: d.format,
    content: d.content,
    sourcePath: d.source.path,
    sourceBranch: d.source.branch,
    sourceReference: d.source.path,
    metadata: d.metadata ?? {},
    ...(sameBlob ? {} : { sourceCommit: d.source.commit_sha, sourceUpdatedAt: new Date(d.updated_at) }),
  };
}

async function syncDecisions(tx: TenantTransaction, run: Run, config: ProjectSyncConfig | undefined) {
  const { target, head, report } = run;
  const stored = await knownDecisionBlobs(tx, target.integrationId);
  const found = await discoverDecisions({
    commitSha: head.sha,
    files: run.files,
    path: config?.decisions?.path,
    known: knownFor(run.kind, stored),
    read: run.read,
  });
  for (const d of found.diagnostics) report.diagnostics.push({ area: "decisions", ...d });
  report.decisions.unchanged += found.unchanged.length;
  for (const decision of found.decisions) {
    const same = stored[decision.external_id] === decision.blob_sha;
    report.decisions[await upsertSyncedDecision(tx, target, toSyncedDecision(decision, same))] += 1;
  }
  if (!marksRemovals(run.kind) || !report.removed || !report.restored) return;
  const marks = await markSourcePresence(
    tx,
    target.integrationId,
    "decisions",
    { removed: found.superseded.map((s) => s.path), present: found.decisions.map((d) => d.external_id) },
    run.now,
  );
  report.removed.decisions = marks.marked;
  report.restored.decisions = marks.cleared;
}

function toSyncedDecision(d: DiscoveredDecision, sameBlob: boolean): SyncedDecision {
  return {
    externalId: d.external_id,
    title: d.title,
    context: d.context,
    decision: d.decision,
    consequences: d.consequences,
    authorName: d.author_name ?? null,
    sourcePath: d.source.path ?? d.external_id,
    sourceReference: d.source.reference,
    blobSha: d.blob_sha,
    ...(sameBlob ? {} : { sourceCommit: d.commit_sha }),
  };
}
