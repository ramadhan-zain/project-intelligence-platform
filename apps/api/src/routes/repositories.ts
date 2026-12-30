// Repositories of a project (T-033, T-122, FR-1.6, FR-1.7, OQ-075–OQ-077). Listing needs `project.read`;
// registering, editing and removing `project.manage`. Each write is audited in the data layer.
import {
  listRepositoriesRoute,
  type Repository as RepositoryBody,
  registerRepositoryRoute,
  removeRepositoryRoute,
  repositoryUrl,
  updateRepositoryRoute,
} from "@pip/contracts";
import {
  type Database,
  listRepositories,
  type Repository,
  RepositoryRegisteredError,
  registerRepository,
  removeRepository,
  updateRepository,
  VersionConflictError,
  withTenant,
} from "@pip/db";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { decodeCursor, ifMatchVersion, nextCursor } from "../lib/http.js";
import { requireProject } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";

export interface RepositoryDeps {
  db: Database;
}

function toRepositoryBody(repository: Repository): RepositoryBody {
  return {
    id: repository.id,
    project_id: repository.projectId,
    provider: repository.provider,
    external_id: repository.externalId,
    name: repository.externalId.slice(repository.externalId.lastIndexOf("/") + 1),
    url: repository.url,
    default_branch: repository.defaultBranch,
    integration_status: repository.integrationStatus,
    last_synced_at: repository.lastSyncedAt?.toISOString() ?? null,
    version: repository.version,
    created_at: repository.createdAt.toISOString(),
  };
}

export function registerRepositoryRoutes(app: FastifyInstance, { db }: RepositoryDeps): void {
  registerRoute(app, listRepositoriesRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId);
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, { orgId, userId: principal.userId }, (tx) =>
      listRepositories(tx, params.projectId, { offset, limit: query.limit }),
    );
    return { items: items.map(toRepositoryBody), next_cursor: nextCursor(offset, items.length, total) };
  });

  registerRoute(app, registerRepositoryRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(
      db,
      principal,
      params.projectId,
      "project.manage",
      "Only owners, admins and the project's managers register repositories",
    );
    try {
      const repository = await withTenant(db, { orgId, userId: principal.userId }, (tx) =>
        registerRepository(tx, params.projectId, {
          provider: body.provider,
          externalId: body.external_id,
          // Stored in one form whatever the caller sent (OQ-076).
          url: repositoryUrl(body.provider, body.external_id),
          defaultBranch: body.default_branch,
        }),
      );
      reply.code(201);
      return toRepositoryBody(repository);
    } catch (err) {
      if (err instanceof RepositoryRegisteredError) {
        throw new HttpError(
          "already_registered",
          "This repository is registered in the organization already",
        );
      }
      throw err;
    }
  });

  const MANAGE_REFUSAL = "Only owners, admins and the project's managers change repositories";
  const repositoryNotFound = () => new HttpError("not_found", "Repository not found");

  registerRoute(app, updateRepositoryRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    const version = ifMatchVersion(req);
    try {
      const repository = await withTenant(db, { orgId, userId: principal.userId }, (tx) =>
        updateRepository(tx, params.projectId, params.repositoryId, version, {
          defaultBranch: body.default_branch,
        }),
      );
      if (!repository) throw repositoryNotFound();
      return toRepositoryBody(repository);
    } catch (err) {
      if (err instanceof VersionConflictError) {
        throw new HttpError("version_conflict", "The repository changed since you read it", {
          current: toRepositoryBody(err.current as Repository),
        });
      }
      throw err;
    }
  });

  registerRoute(app, removeRepositoryRoute, async ({ params, req, reply }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    const removed = await withTenant(db, { orgId, userId: principal.userId }, (tx) =>
      removeRepository(tx, params.projectId, params.repositoryId),
    );
    if (!removed) throw repositoryNotFound();
    reply.code(204);
    return null;
  });
}
