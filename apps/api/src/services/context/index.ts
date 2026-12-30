// The context engine (T-060, FR-7.1–FR-7.4, NFR-5, OQ-140): the minimum structured context an agent needs, read
// from records only. Each FR-7.3 operation is one function over a tenant transaction and the caller's standing in
// the project, so REST (T-066) and MCP (T-063) serve the same answer. Every list is bounded and says when it was
// cut; documents come as references unless their content is asked for, and then within a budget. Each item
// carries its provenance (authoritative, generated or agent-generated, BR-003, BR-012). No LLM call and no
// provider code here (NFR-5): that is a dependency-cruiser rule.
import {
  CANONICAL_TASK_STATUSES,
  type CanonicalTaskStatus,
  DOCUMENT_VISIBILITIES,
  type DocumentCategory,
  type DocumentVisibility,
} from "@pip/contracts";
import {
  type ActivityEntry,
  countTasks,
  type DecisionEntry,
  type DocumentReach,
  type DocumentView,
  findDocumentsByPath,
  getDocumentView,
  getRepository,
  getTaskView,
  listDecisions,
  listDocuments,
  listMilestones,
  listProjectActivity,
  listProjectRequirements,
  listRelatedEntities,
  listRepositories,
  listTaskRequirements,
  listTasks,
  type Project,
  type RelatedEntityType,
  type RelatedRequirement,
  type TaskView,
  type TenantTransaction,
} from "@pip/db";
import { type Action, type Actor, can, type Resource } from "@pip/domain";

/** The caller's standing in one project, as `requireProject` resolves it. */
export interface ContextScope {
  project: Project;
  actor: Actor;
  resource: Resource;
}

/** Bounds of every answer (OQ-140): `default` when the caller names none, never more than `max`. */
export const CONTEXT_LIMITS = {
  tasks: { default: 25, max: 100 },
  activity: { default: 20, max: 50 },
  decisions: { default: 10, max: 50 },
  documents: { default: 20, max: 50 },
  requirements: { default: 20, max: 50 },
  repositories: 20,
  milestones: 10,
  /** Items an overview or a repository context shows per section. */
  section: 5,
  /** Characters of a description, decision or requirement text in a list. */
  excerpt: 280,
  /** Characters of one document's content when content is asked for, and of all of them together. */
  content: 8_000,
  contentBudget: 24_000,
  /** Characters of the one document `documentById` / `documentByPath` returns (T-063). */
  document: 24_000,
  /** Items per section of `relatedEntities`. */
  related: 20,
} as const;

/** The section the caller's grants do not reach; REST and MCP answer it as `403` / a tool error. */
export class ContextForbiddenError extends Error {
  constructor(readonly section: string) {
    super(`Not permitted to read ${section} of this project`);
  }
}

/** A task or repository named by id that is not in the project (or not readable): `404`. */
export class ContextNotFoundError extends Error {
  constructor(readonly entity: "task" | "repository" | "document" | RelatedEntityType) {
    super(`${NOT_FOUND_LABELS[entity]} not found`);
  }
}
const NOT_FOUND_LABELS = {
  task: "Task",
  repository: "Repository",
  document: "Document",
  requirement: "Requirement",
  pull_request: "Pull request",
  commit: "Commit",
} as const;

/** A document path that more than one repository of the project holds: the caller names the repository. */
export class ContextAmbiguousError extends Error {
  constructor(readonly matches: number) {
    super(`${matches} repositories hold a document at this path; name the repository`);
  }
}

export type Authority = "authoritative" | "generated" | "agent_generated";

export interface Provenance {
  authority: Authority;
  source: {
    type: string;
    name?: string | null;
    repository?: string | null;
    path?: string | null;
    url?: string | null;
    commit?: string | null;
  };
}

/** A bounded list: `total` matched, `items.length` shown, `truncated` when there were more. */
export interface Bounded<T> {
  items: T[];
  total: number;
  truncated: boolean;
}

export interface TaskContext {
  id: string;
  external_id: string | null;
  title: string;
  type: string;
  status: CanonicalTaskStatus;
  original_status: string | null;
  priority: string | null;
  assignee: string | null;
  milestone: string | null;
  repository: string | null;
  due_date: string | null;
  is_blocked: boolean;
  description_excerpt: string | null;
  updated_at: string;
  provenance: Provenance;
}

export interface DocumentRef {
  id: string;
  title: string;
  category: DocumentCategory;
  repository: string | null;
  path: string | null;
  version: number;
  updated_at: string;
  provenance: Provenance;
  /** Only when content was asked for, within the budget. */
  content?: string;
  content_truncated?: boolean;
}

export interface ActivityContext {
  id: string;
  occurred_at: string;
  event_type: string;
  entity_type: string;
  entity: string;
  title: string | null;
  repository: string | null;
  provenance: Provenance;
}

export interface DecisionContext {
  id: string;
  external_id: string | null;
  title: string;
  decision_excerpt: string;
  repository: string | null;
  document_id: string | null;
  superseded: boolean;
  updated_at: string;
  provenance: Provenance;
}

export interface RequirementContext {
  id: string;
  code: string;
  title: string;
  status: string;
  approval_status: string;
  version: number;
  priority: string | null;
  related_by: RelatedRequirement["relations"];
  /** The approved version an agent builds against; null until one is approved. */
  approved: {
    version: number;
    title: string;
    description_excerpt: string;
    acceptance_criteria: string;
    approved_at: string | null;
  } | null;
  provenance: Provenance;
}

export interface RepositoryRef {
  id: string;
  name: string;
  full_name: string;
  default_branch: string;
  integration_status: string;
  last_synced_at: string | null;
}

// --- helpers ---

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const shortName = (fullName: string) => fullName.slice(fullName.lastIndexOf("/") + 1);

function excerpt(text: string | null, max: number = CONTEXT_LIMITS.excerpt): string | null {
  if (text == null) return null;
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

function bound(limit: number | undefined, kind: keyof typeof LIST_LIMITS): number {
  const { default: fallback, max } = LIST_LIMITS[kind];
  if (limit === undefined || !Number.isFinite(limit)) return fallback;
  return Math.min(Math.max(1, Math.trunc(limit)), max);
}
const LIST_LIMITS = {
  tasks: CONTEXT_LIMITS.tasks,
  activity: CONTEXT_LIMITS.activity,
  decisions: CONTEXT_LIMITS.decisions,
  documents: CONTEXT_LIMITS.documents,
  requirements: CONTEXT_LIMITS.requirements,
};

const bounded = <T>(items: T[], total: number): Bounded<T> => ({
  items,
  total,
  truncated: total > items.length,
});

const allows = (scope: ContextScope, action: Action) => can(scope.actor, action, scope.resource);

function demand(scope: ContextScope, action: Action, section: string) {
  if (!allows(scope, action)) throw new ContextForbiddenError(section);
}

/** Decisions and requirements are project knowledge: readable where a project-visible document is (OQ-140). */
const readsProjectKnowledge = (scope: ContextScope) => readsDocument(scope, "project", null);

function readsDocument(scope: ContextScope, visibility: DocumentVisibility, createdBy: string | null) {
  return can(scope.actor, "document.read", { ...scope.resource, document: { visibility, createdBy } });
}

/** The visibilities the caller reads, as the document routes compute it (OQ-045). */
function reachOf(scope: ContextScope): DocumentReach {
  const userId = scope.actor.userId;
  return {
    visibilities: DOCUMENT_VISIBILITIES.filter((v) => v !== "private" && readsDocument(scope, v, null)),
    privateOf: readsDocument(scope, "private", userId) ? userId : null,
  };
}

const authorityOf = (origin: string): Authority =>
  origin === "generated" ? "generated" : origin === "agent" ? "agent_generated" : "authoritative";

function toTask(view: TaskView): TaskContext {
  const t = view.task;
  return {
    id: t.id,
    external_id: t.externalId,
    title: t.title,
    type: t.type,
    status: t.status as CanonicalTaskStatus,
    original_status: t.originalStatus,
    priority: t.priority,
    assignee: view.assignee?.name ?? null,
    milestone: view.milestone?.name ?? null,
    repository: view.repository ? shortName(view.repository.externalId) : null,
    due_date: t.dueDate,
    is_blocked: t.status === "blocked" || view.openBlockers > 0,
    description_excerpt: excerpt(t.description),
    updated_at: t.updatedAt.toISOString(),
    provenance: {
      // Tasks are authoritative records: their source owns what it owns, the platform the rest (FR-8.3); an agent's
      // change nobody accepted yet is agent-generated (BR-012, OQ-050).
      authority: t.agentChangedAt && !t.acceptedAt ? "agent_generated" : "authoritative",
      source: {
        type: view.integration ? view.integration.adapterType : "platform",
        repository: view.repository?.externalId ?? null,
        path: t.sourcePath,
        url: t.sourceUrl,
        commit: t.sourceVersion,
      },
    },
  };
}

function toDocumentRef(view: DocumentView): DocumentRef {
  const d = view.document;
  return {
    id: d.id,
    title: d.title,
    category: d.type as DocumentCategory,
    repository: view.repository?.name ?? null,
    path: d.sourcePath,
    version: d.version,
    updated_at: d.updatedAt.toISOString(),
    provenance: {
      authority: authorityOf(d.origin),
      source: {
        type: d.origin,
        name: d.generator,
        path: d.sourcePath,
        url: d.sourceUrl,
        commit: d.sourceCommit,
      },
    },
  };
}

function toActivity(e: ActivityEntry): ActivityContext {
  return {
    id: e.id,
    occurred_at: e.occurredAt.toISOString(),
    event_type: e.eventType,
    entity_type: e.entityType,
    entity: e.entityExternalId,
    title: e.entity?.title ?? null,
    repository: e.repository ? shortName(e.repository.externalId) : null,
    provenance: {
      authority: e.sourceType === "agent" ? "agent_generated" : "authoritative",
      source: { type: e.sourceType, name: e.sourceName, repository: e.repository?.externalId ?? null },
    },
  };
}

function toDecision(d: DecisionEntry): DecisionContext {
  return {
    id: d.id,
    external_id: d.externalId,
    title: d.title,
    decision_excerpt: excerpt(d.decision) ?? "",
    repository: d.repository ? shortName(d.repository.externalId) : null,
    document_id: d.documentId,
    superseded: d.superseded,
    updated_at: d.updatedAt.toISOString(),
    provenance: {
      authority: authorityOf(d.origin),
      source: {
        type: d.origin,
        repository: d.repository?.externalId ?? null,
        path: d.sourcePath,
        url: d.sourceUrl,
        commit: d.sourceCommit,
      },
    },
  };
}

function toRequirement(r: RelatedRequirement): RequirementContext {
  return {
    id: r.id,
    code: r.code,
    title: r.title,
    status: r.status,
    approval_status: r.approvalStatus,
    version: r.version,
    priority: r.priority,
    related_by: r.relations,
    approved: r.approved && {
      version: r.approved.version,
      title: r.approved.title,
      description_excerpt: excerpt(r.approved.description) ?? "",
      acceptance_criteria: excerpt(r.approved.acceptanceCriteria, CONTEXT_LIMITS.content / 4) ?? "",
      approved_at: iso(r.approved.approvedAt),
    },
    provenance: { authority: "authoritative", source: { type: "platform" } },
  };
}

const toRepository = (r: {
  id: string;
  externalId: string;
  defaultBranch: string;
  integrationStatus: string;
  lastSyncedAt: Date | null;
}): RepositoryRef => ({
  id: r.id,
  name: shortName(r.externalId),
  full_name: r.externalId,
  default_branch: r.defaultBranch,
  integration_status: r.integrationStatus,
  last_synced_at: iso(r.lastSyncedAt),
});

/** Adds content to refs in order until the budget is spent; each one at most `CONTEXT_LIMITS.content`. */
function withContent(refs: DocumentRef[], views: DocumentView[]): DocumentRef[] {
  let budget: number = CONTEXT_LIMITS.contentBudget;
  return refs.map((ref, i) => {
    const content = views[i]?.document.content ?? "";
    const room = Math.min(CONTEXT_LIMITS.content, budget);
    budget -= Math.min(content.length, room);
    return { ...ref, content: content.slice(0, room), content_truncated: content.length > room };
  });
}

// --- operations (FR-7.3) ---

export interface DocumentQuery {
  categories?: readonly DocumentCategory[];
  repositoryId?: string;
  limit?: number;
  /** Bodies too, within `CONTEXT_LIMITS.contentBudget`; references only by default. */
  includeContent?: boolean;
}

/** The project's documents the caller reads, by category and repository (FR-7.4), newest change first. */
export async function documentContext(
  tx: TenantTransaction,
  scope: ContextScope,
  query: DocumentQuery = {},
): Promise<Bounded<DocumentRef>> {
  const limit = bound(query.limit, "documents");
  const { items, total } = await listDocuments(tx, scope.project.id, reachOf(scope), {
    types: query.categories?.length ? [...query.categories] : undefined,
    repositoryIds: query.repositoryId ? [query.repositoryId] : undefined,
    limit,
  });
  const refs = items.map(toDocumentRef);
  return bounded(query.includeContent ? withContent(refs, items) : refs, total);
}

export interface TaskQuery {
  statuses?: readonly CanonicalTaskStatus[];
  assigneeId?: string;
  repositoryId?: string;
  milestoneId?: string;
  /** Title or external id contains. */
  q?: string;
  limit?: number;
}

/** The project's tasks by status and the other FR-7.4 filters, most recently changed first. */
export async function projectTasks(
  tx: TenantTransaction,
  scope: ContextScope,
  query: TaskQuery = {},
): Promise<Bounded<TaskContext>> {
  demand(scope, "task.read", "tasks");
  const { items, total } = await listTasks(tx, scope.project.id, {
    statuses: query.statuses,
    assigneeIds: query.assigneeId ? [query.assigneeId] : undefined,
    repositoryIds: query.repositoryId ? [query.repositoryId] : undefined,
    milestoneIds: query.milestoneId ? [query.milestoneId] : undefined,
    q: query.q,
    limit: bound(query.limit, "tasks"),
  });
  return bounded(items.map(toTask), total);
}

export interface ActivityQuery {
  limit?: number;
  since?: Date;
  until?: Date;
  repositoryId?: string;
  entityTypes?: readonly string[];
}

/** The project's latest events, newest first; `since` / `until` bound the date range (FR-7.4). */
export async function recentActivity(
  tx: TenantTransaction,
  scope: ContextScope,
  query: ActivityQuery = {},
): Promise<Bounded<ActivityContext>> {
  demand(scope, "activity.read", "activity");
  const limit = bound(query.limit, "activity");
  // One more than asked tells whether the list was cut, without counting the whole timeline.
  const entries = await listProjectActivity(tx, scope.project.id, {
    from: query.since,
    to: query.until,
    repositoryIds: query.repositoryId ? [query.repositoryId] : undefined,
    entityTypes: query.entityTypes,
    limit: limit + 1,
  });
  const items = entries.slice(0, limit).map(toActivity);
  return {
    items,
    total: entries.length > limit ? limit + 1 : items.length,
    truncated: entries.length > limit,
  };
}

export interface DecisionQuery {
  /** Every word must occur in the decision (structured match, BR-018). */
  query?: string;
  repositoryId?: string;
  from?: Date;
  to?: Date;
  includeSuperseded?: boolean;
  limit?: number;
}

/** The project's technical decisions matching the query, latest change first. */
export async function technicalDecisions(
  tx: TenantTransaction,
  scope: ContextScope,
  query: DecisionQuery = {},
): Promise<Bounded<DecisionContext>> {
  if (!readsProjectKnowledge(scope)) throw new ContextForbiddenError("decisions");
  const { items, total } = await listDecisions(tx, scope.project.id, {
    q: query.query,
    repositoryIds: query.repositoryId ? [query.repositoryId] : undefined,
    from: query.from,
    to: query.to,
    includeSuperseded: query.includeSuperseded,
    limit: bound(query.limit, "decisions"),
  });
  return bounded(items.map(toDecision), total);
}

/** The requirements related to one task of the project (OQ-038, OQ-140), with their approved version. */
export async function relatedRequirements(
  tx: TenantTransaction,
  scope: ContextScope,
  taskId: string,
  query: { statuses?: readonly string[]; limit?: number } = {},
): Promise<{
  task: { id: string; external_id: string | null; title: string };
  requirements: Bounded<RequirementContext>;
}> {
  demand(scope, "task.read", "tasks");
  if (!readsProjectKnowledge(scope)) throw new ContextForbiddenError("requirements");
  const view = await getTaskView(tx, taskId);
  if (!view || view.task.projectId !== scope.project.id) throw new ContextNotFoundError("task");
  const limit = bound(query.limit, "requirements");
  const rows = await listTaskRequirements(tx, taskId, { statuses: query.statuses, limit: limit + 1 });
  return {
    task: { id: view.task.id, external_id: view.task.externalId, title: view.task.title },
    requirements: {
      items: rows.slice(0, limit).map(toRequirement),
      total: rows.length > limit ? limit + 1 : rows.length,
      truncated: rows.length > limit,
    },
  };
}

/** Categories an overview lists as references (FR-7.2). */
const OVERVIEW_CATEGORIES: DocumentCategory[] = [
  "overview",
  "architecture",
  "requirements",
  "specification",
  "deployment",
  "agent_instructions",
];
/** Categories a repository context lists: its conventions, architecture, notes, deployment and testing. */
const REPOSITORY_CATEGORIES: DocumentCategory[] = [
  "agent_instructions",
  "architecture",
  "overview",
  "development_notes",
  "deployment",
  "testing",
];
const ACTIVE_STATUSES: CanonicalTaskStatus[] = ["todo", "in_progress", "in_review", "blocked"];
const OPEN_STATUSES = CANONICAL_TASK_STATUSES.filter((s) => s !== "done" && s !== "cancelled");

export interface ProjectOverview {
  project: {
    id: string;
    name: string;
    description_excerpt: string | null;
    status: string;
    start_date: string | null;
    target_date: string | null;
    project_manager: string | null;
    last_activity_at: string;
  };
  milestones: {
    id: string;
    name: string;
    status: string;
    target_date: string | null;
    done: number;
    total: number;
  }[];
  /** Every canonical status, zero included; null without `task.read`. */
  task_counts: Record<CanonicalTaskStatus, number> | null;
  repositories: Bounded<RepositoryRef>;
  documents: Bounded<DocumentRef>;
  active_tasks: Bounded<TaskContext> | null;
  known_issues: Bounded<TaskContext> | null;
  recent_activity: Bounded<ActivityContext> | null;
  /** Sections the caller's grants do not reach (each null above). */
  omitted: string[];
}

/** What a project is, where it stands and where to read on (FR-7.2): one bounded answer. */
export async function projectOverview(tx: TenantTransaction, scope: ContextScope): Promise<ProjectOverview> {
  const p = scope.project;
  const omitted: string[] = [];
  const readsTasks = allows(scope, "task.read");
  const readsActivity = allows(scope, "activity.read");
  if (!readsTasks) omitted.push("task_counts", "active_tasks", "known_issues");
  if (!readsActivity) omitted.push("recent_activity");

  const milestones = await listMilestones(tx, p.id, ["planned", "active"]);
  const repositories = await listRepositories(tx, p.id, { limit: CONTEXT_LIMITS.repositories });
  const documents = await documentContext(tx, scope, {
    categories: OVERVIEW_CATEGORIES,
    limit: CONTEXT_LIMITS.documents.default,
  });
  let taskCounts: ProjectOverview["task_counts"] = null;
  let activeTasks: ProjectOverview["active_tasks"] = null;
  let knownIssues: ProjectOverview["known_issues"] = null;
  if (readsTasks) {
    const rows = await countTasks(tx, p.id, {}, "status");
    taskCounts = Object.fromEntries(
      CANONICAL_TASK_STATUSES.map((s) => [s, rows.find((r) => r.key === s)?.count ?? 0]),
    ) as Record<CanonicalTaskStatus, number>;
    activeTasks = await projectTasks(tx, scope, { statuses: ACTIVE_STATUSES, limit: CONTEXT_LIMITS.section });
    // Known issues: open bugs (FR-7.2).
    const bugs = await listTasks(tx, p.id, {
      types: ["bug"],
      statuses: OPEN_STATUSES,
      limit: CONTEXT_LIMITS.section,
    });
    knownIssues = bounded(bugs.items.map(toTask), bugs.total);
  }
  return {
    project: {
      id: p.id,
      name: p.name,
      description_excerpt: excerpt(p.description, CONTEXT_LIMITS.excerpt * 2),
      status: p.status,
      start_date: p.startDate,
      target_date: p.targetDate,
      project_manager: p.projectManager?.name ?? null,
      last_activity_at: p.lastActivityAt.toISOString(),
    },
    milestones: milestones.slice(0, CONTEXT_LIMITS.milestones).map((m) => ({
      id: m.milestone.id,
      name: m.milestone.name,
      status: m.milestone.status,
      target_date: m.milestone.targetDate,
      done: m.done,
      total: m.total,
    })),
    task_counts: taskCounts,
    repositories: bounded(repositories.items.map(toRepository), repositories.total),
    documents,
    active_tasks: activeTasks,
    known_issues: knownIssues,
    recent_activity: readsActivity
      ? await recentActivity(tx, scope, { limit: CONTEXT_LIMITS.section })
      : null,
    omitted,
  };
}

export interface RepositoryContext {
  repository: RepositoryRef;
  /** Agent instructions, architecture, notes, deployment and testing documents of this repository. */
  documents: Bounded<DocumentRef>;
  /** Coding conventions: the repository's agent instructions (FR-7.2), with content when asked for. */
  conventions: DocumentRef[];
  active_tasks: Bounded<TaskContext> | null;
  recent_activity: Bounded<ActivityContext> | null;
  decisions: Bounded<DecisionContext> | null;
  omitted: string[];
}

/** One repository of the project: what to read before working in it (FR-7.2, FR-7.3). */
export async function repositoryContext(
  tx: TenantTransaction,
  scope: ContextScope,
  repositoryId: string,
  options: { includeContent?: boolean } = {},
): Promise<RepositoryContext> {
  const repository = await getRepository(tx, repositoryId);
  if (!repository || repository.projectId !== scope.project.id) throw new ContextNotFoundError("repository");
  const omitted: string[] = [];
  const readsTasks = allows(scope, "task.read");
  const readsActivity = allows(scope, "activity.read");
  const readsKnowledge = readsProjectKnowledge(scope);
  if (!readsTasks) omitted.push("active_tasks");
  if (!readsActivity) omitted.push("recent_activity");
  if (!readsKnowledge) omitted.push("decisions");

  const documents = await documentContext(tx, scope, {
    categories: REPOSITORY_CATEGORIES,
    repositoryId,
    limit: CONTEXT_LIMITS.documents.default,
  });
  const conventions = await documentContext(tx, scope, {
    categories: ["agent_instructions"],
    repositoryId,
    limit: CONTEXT_LIMITS.section,
    includeContent: options.includeContent ?? false,
  });
  return {
    repository: toRepository(repository),
    documents,
    conventions: conventions.items,
    active_tasks: readsTasks
      ? await projectTasks(tx, scope, {
          statuses: ACTIVE_STATUSES,
          repositoryId,
          limit: CONTEXT_LIMITS.section * 2,
        })
      : null,
    recent_activity: readsActivity
      ? await recentActivity(tx, scope, { repositoryId, limit: CONTEXT_LIMITS.section * 2 })
      : null,
    decisions: readsKnowledge
      ? await technicalDecisions(tx, scope, { repositoryId, limit: CONTEXT_LIMITS.section })
      : null,
    omitted,
  };
}

/** The project's requirements, or those related to one task, each with its approved version (T-063). */
export async function projectRequirements(
  tx: TenantTransaction,
  scope: ContextScope,
  query: { statuses?: readonly string[]; taskId?: string; limit?: number } = {},
): Promise<Bounded<RequirementContext>> {
  if (query.taskId) {
    const { requirements } = await relatedRequirements(tx, scope, query.taskId, query);
    return requirements;
  }
  if (!readsProjectKnowledge(scope)) throw new ContextForbiddenError("requirements");
  const { items, total } = await listProjectRequirements(tx, scope.project.id, {
    statuses: query.statuses,
    limit: bound(query.limit, "requirements"),
  });
  return bounded(items.map(toRequirement), total);
}

/** One document with its content (at most `CONTEXT_LIMITS.document` characters), version and provenance. */
export async function documentById(
  tx: TenantTransaction,
  scope: ContextScope,
  documentId: string,
): Promise<DocumentRef> {
  const view = await getDocumentView(tx, documentId);
  const d = view?.document;
  // A document the caller does not reach is not found, as on the document routes (OQ-045).
  if (!view || !d || d.projectId !== scope.project.id) throw new ContextNotFoundError("document");
  if (!readsDocument(scope, d.visibility as DocumentVisibility, d.createdBy)) {
    throw new ContextNotFoundError("document");
  }
  const content = d.content ?? "";
  return {
    ...toDocumentRef(view),
    content: content.slice(0, CONTEXT_LIMITS.document),
    content_truncated: content.length > CONTEXT_LIMITS.document,
  };
}

/** The document at `path` (in `repositoryId`, when several repositories hold one there), as `documentById`. */
export async function documentByPath(
  tx: TenantTransaction,
  scope: ContextScope,
  path: string,
  repositoryId?: string,
): Promise<DocumentRef> {
  const ids = await findDocumentsByPath(tx, scope.project.id, path, repositoryId);
  const readable: DocumentRef[] = [];
  for (const id of ids) {
    try {
      readable.push(await documentById(tx, scope, id));
    } catch (err) {
      if (!(err instanceof ContextNotFoundError)) throw err;
    }
  }
  const [first] = readable;
  if (!first) throw new ContextNotFoundError("document");
  if (readable.length > 1) throw new ContextAmbiguousError(readable.length);
  return first;
}

interface Related {
  id: string;
  /** How the item is tied to the entity: a link source (OQ-101), `qa_result`, `design_reference`, `document`. */
  linked_by?: string;
  provenance: Provenance;
}

export interface RelatedEntitiesContext {
  entity: { type: RelatedEntityType; id: string; label: string };
  tasks: (Related & { external_id: string | null; title: string; status: string })[] | null;
  requirements: Bounded<RequirementContext> | null;
  pull_requests:
    | (Related & { number: number; title: string; status: string; repository: string; url: string })[]
    | null;
  commits:
    | (Related & { sha: string; message_excerpt: string; repository: string; url: string | null })[]
    | null;
  qa_results:
    | (Related & { title: string; test_status: string; result: string | null; tested_at: string | null })[]
    | null;
  decisions: (Related & { external_id: string | null; title: string })[] | null;
  documents: (Related & { title: string })[];
  /** Sections the caller's grants do not reach. */
  omitted: string[];
}

const PLATFORM_PROVENANCE: Provenance = { authority: "authoritative", source: { type: "platform" } };

/** Git activity comes from the provider; it is authoritative there (FR-4.8). */
const gitProvenance = (repository: string, url: string | null, commit?: string): Provenance => ({
  authority: "authoritative",
  source: { type: "git_provider", repository, url, ...(commit ? { commit } : {}) },
});

/** What a root entity needs before anything about it is shown. */
const ROOT_SECTION: Record<RelatedEntityType, string> = {
  task: "tasks",
  requirement: "requirements",
  pull_request: "activity",
  commit: "activity",
};

/**
 * What one task, requirement, pull request or commit of the project is linked to (T-063, `get_related_entities`):
 * each section only where the caller's grants reach (else `omitted`), each holding at most `CONTEXT_LIMITS.related`.
 */
export async function relatedEntities(
  tx: TenantTransaction,
  scope: ContextScope,
  entityType: RelatedEntityType,
  entityId: string,
): Promise<RelatedEntitiesContext> {
  const readsTasks = allows(scope, "task.read");
  const readsActivity = allows(scope, "activity.read");
  const readsKnowledge = readsProjectKnowledge(scope);
  const reaches = { tasks: readsTasks, requirements: readsKnowledge, activity: readsActivity };
  if (!reaches[ROOT_SECTION[entityType] as keyof typeof reaches]) {
    throw new ContextForbiddenError(ROOT_SECTION[entityType]);
  }
  const found = await listRelatedEntities(tx, entityType, entityId, CONTEXT_LIMITS.related);
  if (!found.root || found.root.projectId !== scope.project.id) throw new ContextNotFoundError(entityType);

  const omitted: string[] = [];
  const when = <T>(allowed: boolean, section: string, value: () => T): T | null => {
    if (allowed) return value();
    omitted.push(section);
    return null;
  };
  const requirements =
    entityType === "task" && readsKnowledge
      ? (await relatedRequirements(tx, scope, entityId, { limit: CONTEXT_LIMITS.related })).requirements
      : null;
  if (entityType === "task" && !readsKnowledge) omitted.push("requirements");
  return {
    entity: { type: entityType, id: entityId, label: found.root.label },
    tasks: when(readsTasks, "tasks", () =>
      found.tasks.map((t) => ({
        id: t.id,
        external_id: t.externalId,
        title: t.title,
        status: t.status,
        linked_by: t.linkSource,
        provenance: {
          authority: "authoritative" as const,
          source: {
            type: t.source.adapterType ?? "platform",
            repository: t.source.repository,
            path: t.source.path,
            url: t.source.url,
          },
        },
      })),
    ),
    requirements,
    pull_requests: when(readsActivity, "pull_requests", () =>
      found.pullRequests.map((p) => ({
        id: p.id,
        number: p.number,
        title: p.title,
        status: p.status,
        repository: shortName(p.repository),
        url: p.url,
        linked_by: p.linkSource,
        provenance: gitProvenance(p.repository, p.url),
      })),
    ),
    commits: when(readsActivity, "commits", () =>
      found.commits.map((c) => ({
        id: c.id,
        sha: c.sha,
        message_excerpt: excerpt(c.message) ?? "",
        repository: shortName(c.repository),
        url: c.url,
        linked_by: c.linkSource,
        provenance: gitProvenance(c.repository, c.url, c.sha),
      })),
    ),
    qa_results: when(readsKnowledge, "qa_results", () =>
      found.qaResults.map((q) => ({
        id: q.id,
        title: q.title,
        test_status: q.testStatus,
        result: q.result,
        tested_at: iso(q.testedAt),
        provenance: PLATFORM_PROVENANCE,
      })),
    ),
    decisions: when(readsKnowledge, "decisions", () =>
      found.decisions.map((d) => ({
        id: d.id,
        external_id: d.externalId,
        title: d.title,
        linked_by: d.source,
        provenance: {
          authority: authorityOf(d.origin),
          source: { type: d.origin, path: d.sourcePath, url: d.sourceUrl },
        },
      })),
    ),
    documents: found.documents
      .filter((d) => readsDocument(scope, d.visibility as DocumentVisibility, d.createdBy))
      .map((d) => ({
        id: d.id,
        title: d.title,
        linked_by: "document_link",
        provenance: { authority: authorityOf(d.origin), source: { type: d.origin, path: d.sourcePath } },
      })),
    omitted,
  };
}

export {
  type CachedAnswer,
  CONTEXT_CACHE_TTL_MS,
  CONTEXT_OPERATIONS,
  type ContextOperation,
  cachedContext,
} from "./cache.js";
