// The read tools of the MCP tools contract over the context engine (T-063, T-066, FR-8.1, FR-8.4, OQ-148): each
// resolves the caller's standing in the project (as the REST routes do), runs the engine in that tenant scope with
// the caller's grants, through the context cache (T-061). MCP and REST both call `contextTools`, so the two
// interfaces answer the same payload for the same arguments (NFR-11).
import type { MCP_READ_TOOLS, McpReadTool } from "@pip/contracts";
import {
  type Database,
  findEntityProject,
  findProjectOrganization,
  type ProjectEntityType,
  withTenant,
} from "@pip/db";
import type { z } from "zod";
import { HttpError } from "../../errors.js";
import { type Caller, requireProject } from "../../membership.js";
import { type ContextOperation, cachedContext } from "./cache.js";
import {
  ContextNotFoundError,
  type ContextScope,
  documentById,
  documentByPath,
  projectOverview,
  projectRequirements,
  projectTasks,
  recentActivity,
  relatedEntities,
  repositoryContext,
  technicalDecisions,
} from "./index.js";

/** The arguments of a read tool, as its contract input schema parses them. */
export type ContextToolArgs<T extends McpReadTool> = z.output<(typeof MCP_READ_TOOLS)[T]["input"]>;
type Args<T extends McpReadTool> = ContextToolArgs<T>;
const list = <T>(value: T | T[] | undefined): T[] | undefined =>
  value === undefined ? undefined : Array.isArray(value) ? value : [value];

/**
 * The read tools of the MCP tools contract, bound to one caller: MCP (T-063) and the REST context routes (T-066)
 * call these same handlers, so both answer the same payload. `projectId`, when given (REST), is the project the
 * caller named: an entity of another project is not found there.
 */
export function contextTools(db: Database, caller: Caller, options: { projectId?: string } = {}) {
  /** Runs `fn` in the project's tenant scope with the caller's grants; a project they cannot read is not found. */
  async function inProject<T>(
    projectId: string,
    fn: (tx: Parameters<Parameters<typeof withTenant>[2]>[0], scope: ContextScope) => Promise<T>,
  ) {
    const standing = await requireProject(db, caller, projectId);
    return withTenant(db, { orgId: standing.orgId, userId: caller.userId }, (tx) =>
      fn(tx, { project: standing.project, actor: standing.actor, resource: standing.resource }),
    );
  }

  /** The organization of the project the caller named, when they are a member of it. */
  const projectOrganization = (projectId: string) => findProjectOrganization(db, caller.userId, projectId);

  /**
   * The project of an entity named by id alone: in the token's organization only (OQ-137), or with a session in the
   * organization of the project the caller named.
   */
  async function projectOf(type: ProjectEntityType, id: string): Promise<string> {
    const orgId =
      caller.token?.organizationId ??
      (options.projectId ? await projectOrganization(options.projectId) : null);
    const projectId = orgId
      ? await withTenant(db, { orgId, userId: caller.userId }, (tx) => findEntityProject(tx, type, id))
      : null;
    if (!projectId || (options.projectId && projectId !== options.projectId))
      throw new ContextNotFoundError(type);
    return projectId;
  }

  /** As `inProject`, for an entity: the project's "not found" becomes the entity's, so nothing leaks. */
  async function inProjectOf<T>(
    type: ProjectEntityType,
    id: string,
    fn: Parameters<typeof inProject<T>>[1],
  ): Promise<T> {
    const projectId = await projectOf(type, id);
    try {
      return await inProject(projectId, fn);
    } catch (err) {
      if (err instanceof HttpError && err.code === "not_found") throw new ContextNotFoundError(type);
      throw err;
    }
  }

  type InScope<T> = Parameters<typeof inProject<T>>[1];
  /** `fn` through the context cache (T-061): keyed by the tool's arguments and the caller's standing. */
  const cached =
    <T>(operation: ContextOperation, args: unknown, fn: InScope<T>): InScope<T> =>
    async (tx, s) =>
      (await cachedContext(tx, s, operation, args, () => fn(tx, s))).value;

  const handlers = {
    get_project_overview: (a) =>
      inProject(
        a.project_id,
        cached("project_overview", a, (tx, s) => projectOverview(tx, s)),
      ),
    get_repository_context: (a) =>
      inProjectOf(
        "repository",
        a.repository_id,
        cached("repository_context", a, (tx, s) =>
          repositoryContext(tx, s, a.repository_id, { includeContent: a.include_content }),
        ),
      ),
    get_project_tasks: (a) =>
      inProject(
        a.project_id,
        cached("project_tasks", a, (tx, s) =>
          projectTasks(tx, s, {
            statuses: list(a.status),
            assigneeId: a.assignee,
            repositoryId: a.repository_id,
            q: a.query,
            limit: a.limit,
          }),
        ),
      ),
    get_recent_activity: (a) =>
      inProject(
        a.project_id,
        cached("recent_activity", a, (tx, s) =>
          recentActivity(tx, s, {
            limit: a.limit,
            since: a.since ? new Date(a.since) : undefined,
            repositoryId: a.repository_id,
          }),
        ),
      ),
    get_project_requirements: (a) =>
      inProject(
        a.project_id,
        cached("project_requirements", a, (tx, s) =>
          projectRequirements(tx, s, { statuses: list(a.status), taskId: a.task_id, limit: a.limit }),
        ),
      ),
    get_technical_decisions: (a) =>
      inProject(
        a.project_id,
        cached("technical_decisions", a, (tx, s) =>
          technicalDecisions(tx, s, {
            query: a.query,
            repositoryId: a.repository_id,
            includeSuperseded: a.include_superseded,
            limit: a.limit,
          }),
        ),
      ),
    get_document: (a) =>
      a.document_id
        ? inProjectOf(
            "document",
            a.document_id,
            cached("document", a, (tx, s) => documentById(tx, s, a.document_id as string)),
          )
        : inProject(
            a.project_id as string,
            cached("document", a, (tx, s) => documentByPath(tx, s, a.path as string, a.repository_id)),
          ),
    get_related_entities: (a) =>
      inProjectOf(
        a.entity_type,
        a.entity_id,
        cached("related_entities", a, (tx, s) => relatedEntities(tx, s, a.entity_type, a.entity_id)),
      ),
  } satisfies { [T in McpReadTool]: (args: Args<T>) => Promise<unknown> };
  return handlers;
}
