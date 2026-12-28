// Reads of the context engine (T-060, T-063, FR-7.3, OQ-140) that no screen has yet: technical decisions by a
// structured text match (no vectors, BR-018), requirements, documents by path, what an entity is linked to. All run
// in the caller's tenant context; the engine decides who may read them.
import { type SQL, sql } from "drizzle-orm";
import type { TenantTransaction } from "./tenant.js";

export interface DecisionFilter {
  /** Every word must occur in the title, context, decision or consequences, case-insensitive. */
  q?: string;
  repositoryIds?: readonly string[];
  /** Inclusive bounds on `updated_at`. */
  from?: Date;
  to?: Date;
  /** Also decisions whose source file is gone (superseded, OQ-131). */
  includeSuperseded?: boolean;
  limit?: number;
}

export interface DecisionEntry {
  id: string;
  externalId: string | null;
  title: string;
  decision: string;
  origin: string;
  repository: { id: string; externalId: string } | null;
  documentId: string | null;
  sourcePath: string | null;
  sourceUrl: string | null;
  sourceCommit: string | null;
  superseded: boolean;
  updatedAt: Date;
}

const escapeLike = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** The project's decisions matching the filter, latest change first, and how many match. */
export async function listDecisions(
  tx: TenantTransaction,
  projectId: string,
  filter: DecisionFilter = {},
): Promise<{ items: DecisionEntry[]; total: number }> {
  const conditions: SQL[] = [sql`d.project_id = ${projectId}`];
  for (const word of (filter.q ?? "").split(/\s+/).filter(Boolean).slice(0, 10)) {
    const p = escapeLike(word);
    conditions.push(
      sql`(d.title ilike ${p} or d.context ilike ${p} or d.decision ilike ${p} or d.consequences ilike ${p})`,
    );
  }
  if (filter.repositoryIds?.length) {
    conditions.push(
      sql`d.repository_id in (${sql.join(
        filter.repositoryIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
    );
  }
  if (filter.from) conditions.push(sql`d.updated_at >= ${filter.from.toISOString()}`);
  if (filter.to) conditions.push(sql`d.updated_at <= ${filter.to.toISOString()}`);
  if (!filter.includeSuperseded) conditions.push(sql`d.source_removed_at is null`);
  const where = sql.join(conditions, sql` and `);
  const rows = (await tx.execute(sql`
    select d.id, d.external_id, d.title, d.decision, d.origin, d.repository_id, r.external_id as repository_name,
      d.document_id, d.source_path, d.source_url, d.source_commit, d.source_removed_at is not null as superseded,
      d.updated_at, count(*) over ()::int as total
    from technical_decisions d left join repositories r on r.id = d.repository_id
    where ${where}
    order by d.updated_at desc, d.id
    limit ${filter.limit ?? 20}`)) as unknown as Record<string, unknown>[];
  const total = rows.length > 0 ? (rows[0]?.total as number) : await countDecisions(tx, where);
  return {
    total,
    items: rows.map((r) => ({
      id: r.id as string,
      externalId: r.external_id as string | null,
      title: r.title as string,
      decision: r.decision as string,
      origin: r.origin as string,
      repository: r.repository_id
        ? { id: r.repository_id as string, externalId: r.repository_name as string }
        : null,
      documentId: r.document_id as string | null,
      sourcePath: r.source_path as string | null,
      sourceUrl: r.source_url as string | null,
      sourceCommit: r.source_commit as string | null,
      superseded: r.superseded as boolean,
      updatedAt: new Date(r.updated_at as string),
    })),
  };
}

async function countDecisions(tx: TenantTransaction, where: SQL): Promise<number> {
  const [row] = (await tx.execute(
    sql`select count(*)::int as n from technical_decisions d where ${where}`,
  )) as unknown as { n: number }[];
  return row?.n ?? 0;
}

/** How a requirement is related to a task (OQ-140); `link` is the explicit link of T-080 (OQ-152). */
export type RequirementRelation = "link" | "qa_result" | "design_reference" | "document" | "mention";

export interface RelatedRequirement {
  id: string;
  code: string;
  title: string;
  status: string;
  approvalStatus: string;
  version: number;
  priority: string | null;
  relations: RequirementRelation[];
  /** The latest approved version, what an agent builds against; null until one is approved. */
  approved: {
    version: number;
    title: string;
    description: string;
    acceptanceCriteria: string;
    approvedAt: Date | null;
  } | null;
}

/**
 * The requirements of the task's project related to it: an explicit requirement ↔ task link (T-080), a QA result
 * or a design reference naming both, a document linked to both, or the requirement's code in the task's title,
 * description or labels (whole word, case-insensitive).
 */
export async function listTaskRequirements(
  tx: TenantTransaction,
  taskId: string,
  filter: { statuses?: readonly string[]; limit?: number } = {},
): Promise<RelatedRequirement[]> {
  const statuses = filter.statuses?.length
    ? sql`and r.status in (${sql.join(
        filter.statuses.map((s) => sql`${s}`),
        sql`, `,
      )})`
    : sql``;
  const rows = (await tx.execute(sql`
    with t as (
      select id, project_id, title || ' ' || coalesce(description, '') as text, labels from tasks where id = ${taskId}
    ),
    related as (
      select r.id, array_remove(array[
        case when exists (select 1 from requirement_task_links rl where rl.task_id = t.id and rl.requirement_id = r.id)
          then 'link' end,
        case when exists (select 1 from qa_results q where q.task_id = t.id and q.requirement_id = r.id)
          then 'qa_result' end,
        case when exists (select 1 from design_references dr where dr.task_id = t.id and dr.requirement_id = r.id)
          then 'design_reference' end,
        case when exists (select 1 from document_links a join document_links b on b.document_id = a.document_id
            join documents doc on doc.id = a.document_id and doc.deleted_at is null
            where a.entity_type = 'task' and a.entity_id = t.id
              and b.entity_type = 'requirement' and b.entity_id = r.id)
          then 'document' end,
        case when t.text ~* ('(^|[^A-Za-z0-9_])' || replace(r.code, '.', '\\.') || '($|[^A-Za-z0-9_.-])')
            or exists (select 1 from unnest(t.labels) l where lower(l) = lower(r.code))
          then 'mention' end
      ], null) as relations
      from requirements r join t on r.project_id = t.project_id
      where true ${statuses}
    )
    select r.id, r.code, r.title, r.status, r.approval_status, r.version, r.priority, related.relations,
      v.version as approved_version, v.title as approved_title, v.description as approved_description,
      v.acceptance_criteria as approved_criteria, v.approved_at
    from related join requirements r on r.id = related.id
    left join lateral (
      select * from requirement_versions rv
      where rv.requirement_id = r.id and rv.approval_status = 'approved'
      order by rv.version desc limit 1
    ) v on true
    where cardinality(related.relations) > 0
    order by r.code
    limit ${filter.limit ?? 20}`)) as unknown as Record<string, unknown>[];
  return rows.map((r) => toRequirement(r, r.relations as RequirementRelation[]));
}

/** The project's requirements by code, each with its latest approved version (T-063, `get_project_requirements`). */
export async function listProjectRequirements(
  tx: TenantTransaction,
  projectId: string,
  filter: { statuses?: readonly string[]; limit?: number } = {},
): Promise<{ items: RelatedRequirement[]; total: number }> {
  const statuses = filter.statuses?.length
    ? sql`and r.status in (${sql.join(
        filter.statuses.map((s) => sql`${s}`),
        sql`, `,
      )})`
    : sql``;
  const rows = (await tx.execute(sql`
    select r.id, r.code, r.title, r.status, r.approval_status, r.version, r.priority,
      v.version as approved_version, v.title as approved_title, v.description as approved_description,
      v.acceptance_criteria as approved_criteria, v.approved_at, count(*) over ()::int as total
    from requirements r
    left join lateral (
      select * from requirement_versions rv
      where rv.requirement_id = r.id and rv.approval_status = 'approved'
      order by rv.version desc limit 1
    ) v on true
    where r.project_id = ${projectId} ${statuses}
    order by r.code
    limit ${filter.limit ?? 20}`)) as unknown as Record<string, unknown>[];
  return { items: rows.map((r) => toRequirement(r, [])), total: (rows[0]?.total as number | undefined) ?? 0 };
}

function toRequirement(r: Record<string, unknown>, relations: RequirementRelation[]): RelatedRequirement {
  return {
    id: r.id as string,
    code: r.code as string,
    title: r.title as string,
    status: r.status as string,
    approvalStatus: r.approval_status as string,
    version: r.version as number,
    priority: r.priority as string | null,
    relations,
    approved:
      r.approved_version == null
        ? null
        : {
            version: r.approved_version as number,
            title: r.approved_title as string,
            description: r.approved_description as string,
            acceptanceCriteria: r.approved_criteria as string,
            approvedAt: r.approved_at ? new Date(r.approved_at as string) : null,
          },
  };
}

/** Documents of the project (not deleted) at `path`, newest change first; several repositories may share a path. */
export async function findDocumentsByPath(
  tx: TenantTransaction,
  projectId: string,
  path: string,
  repositoryId?: string,
): Promise<string[]> {
  const repository = repositoryId ? sql`and repository_id = ${repositoryId}` : sql``;
  const rows = (await tx.execute(sql`
    select id from documents
    where project_id = ${projectId} and source_path = ${path} and deleted_at is null ${repository}
    order by updated_at desc, id
    limit 10`)) as unknown as { id: string }[];
  return rows.map((r) => r.id);
}

/** Kinds of entity `listRelatedEntities` starts from (T-063, `get_related_entities`). */
export const RELATED_ENTITY_TYPES = ["task", "requirement", "pull_request", "commit"] as const;
export type RelatedEntityType = (typeof RELATED_ENTITY_TYPES)[number];

export interface RelatedEntities {
  /** The entity itself: its project and a label; null when the current organization has no such entity. */
  root: { projectId: string; label: string } | null;
  tasks: {
    id: string;
    externalId: string | null;
    title: string;
    status: string;
    linkSource: string;
    /** Where the task comes from; `adapterType` null for a platform task. */
    source: {
      adapterType: string | null;
      repository: string | null;
      path: string | null;
      url: string | null;
    };
  }[];
  pullRequests: {
    id: string;
    number: number;
    title: string;
    status: string;
    repository: string;
    url: string;
    linkSource: string;
  }[];
  commits: {
    id: string;
    sha: string;
    message: string;
    repository: string;
    url: string | null;
    linkSource: string;
  }[];
  qaResults: {
    id: string;
    title: string;
    testStatus: string;
    result: string | null;
    testedAt: Date | null;
  }[];
  decisions: {
    id: string;
    externalId: string | null;
    title: string;
    /** How the decision was tied to the change. */
    source: string;
    origin: string;
    sourcePath: string | null;
    sourceUrl: string | null;
  }[];
  /** Documents linked to the entity, with what the caller's reach is checked against. */
  documents: {
    id: string;
    title: string;
    visibility: string;
    createdBy: string | null;
    origin: string;
    sourcePath: string | null;
  }[];
}

const rowsOf = async (tx: TenantTransaction, query: SQL) =>
  (await tx.execute(query)) as unknown as Record<string, unknown>[];

/**
 * What one task, requirement, pull request or commit is linked to: tasks (through the git link tables, requirement
 * links, QA results, design references and shared documents), pull requests and commits (git links), QA results, technical decisions
 * (decision changes), and linked documents. Suppressed links are left out (OQ-101). Each list holds at most `limit`.
 */
export async function listRelatedEntities(
  tx: TenantTransaction,
  entityType: RelatedEntityType,
  entityId: string,
  limit = 20,
): Promise<RelatedEntities> {
  const empty: RelatedEntities = {
    root: null,
    tasks: [],
    pullRequests: [],
    commits: [],
    qaResults: [],
    decisions: [],
    documents: [],
  };
  const rootQuery = {
    task: sql`select project_id, coalesce(external_id || ' ', '') || title as label from tasks where id = ${entityId}`,
    requirement: sql`select project_id, code || ' ' || title as label from requirements where id = ${entityId}`,
    pull_request: sql`select project_id, '#' || number || ' ' || title as label
      from pull_requests where id = ${entityId}`,
    commit: sql`select project_id, left(sha, 12) || ' ' || split_part(message, E'\n', 1) as label
      from commits where id = ${entityId}`,
  }[entityType];
  const [root] = await rowsOf(tx, rootQuery);
  if (!root) return empty;
  const result: RelatedEntities = {
    ...empty,
    root: { projectId: root.project_id as string, label: root.label as string },
  };

  const taskColumns = sql`t.id, t.external_id, t.title, t.status, t.source_path, t.source_url,
    (select i.adapter_type from repository_integrations i where i.id = t.integration_id) as adapter_type,
    (select r.external_id from repository_integrations i join repositories r on r.id = i.repository_id
      where i.id = t.integration_id) as source_repository`;
  const toTasks = (rows: Record<string, unknown>[]) =>
    rows.map((r) => ({
      id: r.id as string,
      externalId: r.external_id as string | null,
      title: r.title as string,
      status: r.status as string,
      linkSource: r.link_source as string,
      source: {
        adapterType: r.adapter_type as string | null,
        repository: r.source_repository as string | null,
        path: r.source_path as string | null,
        url: r.source_url as string | null,
      },
    }));
  const toPullRequests = (rows: Record<string, unknown>[]) =>
    rows.map((r) => ({
      id: r.id as string,
      number: r.number as number,
      title: r.title as string,
      status: r.status as string,
      repository: r.repository as string,
      url: r.url as string,
      linkSource: r.link_source as string,
    }));
  const toCommits = (rows: Record<string, unknown>[]) =>
    rows.map((r) => ({
      id: r.id as string,
      sha: r.sha as string,
      message: r.message as string,
      repository: r.repository as string,
      url: r.url as string | null,
      linkSource: r.link_source as string,
    }));
  const decisionsOf = (where: SQL) =>
    rowsOf(
      tx,
      sql`select distinct on (d.id) d.id, d.external_id, d.title, dc.source, d.origin, d.source_path, d.source_url
        from decision_changes dc join technical_decisions d on d.id = dc.decision_id
        where ${where} order by d.id limit ${limit}`,
    );
  const toDecisions = (rows: Record<string, unknown>[]) =>
    rows.map((r) => ({
      id: r.id as string,
      externalId: r.external_id as string | null,
      title: r.title as string,
      source: r.source as string,
      origin: r.origin as string,
      sourcePath: r.source_path as string | null,
      sourceUrl: r.source_url as string | null,
    }));
  const qaOf = async (where: SQL) =>
    (
      await rowsOf(
        tx,
        sql`select id, title, test_status, result, tested_at from qa_results q
          where ${where} order by coalesce(tested_at, created_at) desc limit ${limit}`,
      )
    ).map((r) => ({
      id: r.id as string,
      title: r.title as string,
      testStatus: r.test_status as string,
      result: r.result as string | null,
      testedAt: r.tested_at ? new Date(r.tested_at as string) : null,
    }));

  if (entityType === "task") {
    result.pullRequests = toPullRequests(
      await rowsOf(
        tx,
        sql`select p.id, p.number, p.title, p.status, r.external_id as repository, p.url, l.source as link_source
          from task_pull_requests l join pull_requests p on p.id = l.pull_request_id
          join repositories r on r.id = p.repository_id
          where l.task_id = ${entityId} and not l.suppressed order by p.updated_at desc limit ${limit}`,
      ),
    );
    result.commits = toCommits(
      await rowsOf(
        tx,
        sql`select c.id, c.sha, c.message, r.external_id as repository, c.url, l.source as link_source
          from task_commits l join commits c on c.id = l.commit_id join repositories r on r.id = c.repository_id
          where l.task_id = ${entityId} and not l.suppressed order by c.committed_at desc limit ${limit}`,
      ),
    );
    result.qaResults = await qaOf(sql`q.task_id = ${entityId}`);
    result.decisions = toDecisions(
      await decisionsOf(sql`dc.commit_id in (
          select commit_id from task_commits where task_id = ${entityId} and not suppressed)
        or dc.pull_request_id in (
          select pull_request_id from task_pull_requests where task_id = ${entityId} and not suppressed)`),
    );
  } else if (entityType === "requirement") {
    result.tasks = toTasks(
      await rowsOf(
        tx,
        sql`select distinct on (t.id) ${taskColumns}, x.link_source from (
            select task_id, 'link' as link_source from requirement_task_links where requirement_id = ${entityId}
            union all
            select task_id, 'qa_result' from qa_results
              where requirement_id = ${entityId} and task_id is not null
            union all
            select task_id, 'design_reference' from design_references
              where requirement_id = ${entityId} and task_id is not null
            union all
            select a.entity_id, 'document' from document_links a join document_links b on b.document_id = a.document_id
              join documents doc on doc.id = a.document_id and doc.deleted_at is null
              where a.entity_type = 'task' and b.entity_type = 'requirement' and b.entity_id = ${entityId}
          ) x join tasks t on t.id = x.task_id
          order by t.id, x.link_source <> 'link', x.link_source limit ${limit}`,
      ),
    );
    result.qaResults = await qaOf(sql`q.requirement_id = ${entityId}`);
  } else {
    const link = entityType === "pull_request" ? sql`task_pull_requests` : sql`task_commits`;
    const column = entityType === "pull_request" ? sql`pull_request_id` : sql`commit_id`;
    result.tasks = toTasks(
      await rowsOf(
        tx,
        sql`select ${taskColumns}, l.source as link_source from ${link} l join tasks t on t.id = l.task_id
          where l.${column} = ${entityId} and not l.suppressed order by t.updated_at desc limit ${limit}`,
      ),
    );
    result.decisions = toDecisions(await decisionsOf(sql`dc.${column} = ${entityId}`));
  }

  if (entityType === "task" || entityType === "requirement") {
    const documents = await rowsOf(
      tx,
      sql`select d.id, d.title, d.visibility, d.created_by, d.origin, d.source_path
        from document_links l join documents d on d.id = l.document_id
        where l.entity_type = ${entityType} and l.entity_id = ${entityId} and d.deleted_at is null
        order by d.updated_at desc limit ${limit}`,
    );
    result.documents = documents.map((r) => ({
      id: r.id as string,
      title: r.title as string,
      visibility: r.visibility as string,
      createdBy: r.created_by as string | null,
      origin: r.origin as string,
      sourcePath: r.source_path as string | null,
    }));
  }
  return result;
}

const ENTITY_TABLES = {
  task: sql`tasks`,
  requirement: sql`requirements`,
  pull_request: sql`pull_requests`,
  commit: sql`commits`,
  document: sql`documents`,
  repository: sql`repositories`,
} as const;
export type ProjectEntityType = keyof typeof ENTITY_TABLES;

/**
 * The project of a task, requirement, pull request, commit, document or repository of the current organization
 * (RLS hides any other), so a caller holding only an id can be checked against that project (T-063). Null when
 * there is none; a deleted document or removed repository counts as none.
 */
export async function findEntityProject(
  tx: TenantTransaction,
  entityType: ProjectEntityType,
  entityId: string,
): Promise<string | null> {
  const live =
    entityType === "document"
      ? sql`and deleted_at is null`
      : entityType === "repository"
        ? sql`and removed_at is null`
        : sql``;
  const [row] = await rowsOf(
    tx,
    sql`select project_id from ${ENTITY_TABLES[entityType]} where id = ${entityId} ${live}`,
  );
  return (row?.project_id as string | undefined) ?? null;
}
