// REST context routes (T-066, FR-8.4, NFR-11, OQ-148): each read tool of the MCP tools contract as a GET under
// `/api/projects/:projectId/context`. The query parameters become the tool's arguments and the answer comes from
// the same `contextTools` handler MCP calls, so both interfaces answer the same payload. An entity of another
// project is not found here; a section the caller's grants do not reach is `403`, an ambiguous path `409`.
import {
  getContextActivityRoute,
  getContextDecisionsRoute,
  getContextDocumentByPathRoute,
  getContextDocumentRoute,
  getContextOverviewRoute,
  getContextRelatedRoute,
  getContextRepositoryRoute,
  getContextRequirementsRoute,
  getContextTasksRoute,
} from "@pip/contracts";
import type { Database } from "@pip/db";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";
import {
  ContextAmbiguousError,
  ContextForbiddenError,
  ContextNotFoundError,
} from "../services/context/index.js";
import { contextTools } from "../services/context/tools.js";

export interface ContextRouteDeps {
  db: Database;
}

/** The context engine's refusals as REST errors. */
async function answer<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ContextNotFoundError) throw new HttpError("not_found", err.message);
    if (err instanceof ContextForbiddenError) throw new HttpError("forbidden", err.message);
    if (err instanceof ContextAmbiguousError) throw new HttpError("ambiguous", err.message);
    throw err;
  }
}

export function registerContextRoutes(app: FastifyInstance, deps: ContextRouteDeps): void {
  const tools = (principal: Principal | null | undefined, projectId: string) => {
    const p = principal as Principal;
    return contextTools(deps.db, { userId: p.userId, token: p.token }, { projectId });
  };
  // `undefined` values are dropped: the arguments then equal what an MCP client sends, and so does the cache key.
  const args = <T extends object>(value: T): T =>
    Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;

  registerRoute(app, getContextOverviewRoute, async ({ params, req }) =>
    answer(() =>
      tools(req.principal, params.projectId).get_project_overview({ project_id: params.projectId }),
    ),
  );

  registerRoute(app, getContextRepositoryRoute, async ({ params, query, req }) =>
    answer(() =>
      tools(req.principal, params.projectId).get_repository_context(
        args({ repository_id: params.repositoryId, include_content: query.include_content }),
      ),
    ),
  );

  registerRoute(app, getContextTasksRoute, async ({ params, query, req }) =>
    answer(() =>
      tools(req.principal, params.projectId).get_project_tasks(
        args({ project_id: params.projectId, ...query }),
      ),
    ),
  );

  registerRoute(app, getContextActivityRoute, async ({ params, query, req }) =>
    answer(() =>
      tools(req.principal, params.projectId).get_recent_activity(
        args({ project_id: params.projectId, ...query }),
      ),
    ),
  );

  registerRoute(app, getContextRequirementsRoute, async ({ params, query, req }) =>
    answer(() =>
      tools(req.principal, params.projectId).get_project_requirements(
        args({ project_id: params.projectId, ...query }),
      ),
    ),
  );

  registerRoute(app, getContextDecisionsRoute, async ({ params, query, req }) =>
    answer(() =>
      tools(req.principal, params.projectId).get_technical_decisions(
        args({ project_id: params.projectId, ...query }),
      ),
    ),
  );

  registerRoute(app, getContextDocumentRoute, async ({ params, req }) =>
    answer(() => tools(req.principal, params.projectId).get_document({ document_id: params.documentId })),
  );

  registerRoute(app, getContextDocumentByPathRoute, async ({ params, query, req }) =>
    answer(() =>
      tools(req.principal, params.projectId).get_document(args({ project_id: params.projectId, ...query })),
    ),
  );

  registerRoute(app, getContextRelatedRoute, async ({ params, req }) =>
    answer(() =>
      tools(req.principal, params.projectId).get_related_entities({
        entity_type: params.entityType,
        entity_id: params.entityId,
      }),
    ),
  );
}
