// Reads of the context engine (T-060, FR-7.3, OQ-140) that no screen has yet: technical decisions by a structured
// text match (no vectors, BR-018), and the requirements related to a task. Both run in the caller's tenant
// context; the engine decides who may read them.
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

/** How a requirement is related to a task (OQ-140). */
export type RequirementRelation = "qa_result" | "design_reference" | "document" | "mention";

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
 * The requirements of the task's project related to it, by code: through a QA result or a design reference
 * naming both, a document linked to both, or the requirement's code in the task's title, description or labels
 * (whole word, case-insensitive). The explicit requirement ↔ task link of T-080 joins this list when it exists.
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
  return rows.map((r) => ({
    id: r.id as string,
    code: r.code as string,
    title: r.title as string,
    status: r.status as string,
    approvalStatus: r.approval_status as string,
    version: r.version as number,
    priority: r.priority as string | null,
    relations: r.relations as RequirementRelation[],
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
  }));
}
