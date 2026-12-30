// External documentation sources (T-097, FR-11.7, FR-11.1; OQ-151, OQ-175): owners, admins and the project's
// managers list, add and remove a project's Notion sources. The token is encrypted with SECRETS_ENCRYPTION_KEY when
// added and never answered; without the key adding is `503`. The worker's documentation job reads the sources.
import {
  createDocumentationSourceRoute,
  type DocumentationSource as DocumentationSourceBody,
  listDocumentationSourcesRoute,
  removeDocumentationSourceRoute,
} from "@pip/contracts";
import {
  createDocumentationSource,
  type Database,
  type DocumentationSource,
  type Keyring,
  listDocumentationSources,
  removeDocumentationSource,
  withTenant,
} from "@pip/db";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { requireProject } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";

export interface DocumentationSourceDeps {
  db: Database;
  /** Encrypts source tokens; absent without SECRETS_ENCRYPTION_KEY. */
  keyring?: Keyring;
}

const MANAGE_REFUSAL = "Only owners, admins and the project's managers manage documentation sources";

const toBody = (s: DocumentationSource): DocumentationSourceBody => ({
  id: s.id,
  project_id: s.projectId,
  provider: s.provider,
  name: s.name,
  configuration: {
    pages: s.configuration.pages ?? [],
    databases: s.configuration.databases ?? [],
    categories: s.configuration.categories ?? {},
  },
  status: s.status === "removed" ? "error" : s.status,
  last_synced_at: s.lastSyncedAt ? s.lastSyncedAt.toISOString() : null,
  last_error: s.lastError,
  created_at: s.createdAt.toISOString(),
});

export function registerDocumentationSourceRoutes(
  app: FastifyInstance,
  { db, keyring }: DocumentationSourceDeps,
) {
  registerRoute(app, listDocumentationSourcesRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    const items = await withTenant(db, { orgId, userId: principal.userId }, (tx) =>
      listDocumentationSources(tx, params.projectId),
    );
    return { items: items.map(toBody) };
  });

  registerRoute(app, createDocumentationSourceRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    if (!keyring)
      throw new HttpError("unavailable", "Source tokens cannot be stored: SECRETS_ENCRYPTION_KEY is not set");
    const source = await withTenant(db, { orgId, userId: principal.userId }, (tx) =>
      createDocumentationSource(tx, keyring, {
        projectId: params.projectId,
        provider: body.provider,
        name: body.name,
        configuration: { pages: body.pages, databases: body.databases, categories: body.categories },
        token: body.token,
      }),
    );
    reply.code(201);
    return toBody(source);
  });

  registerRoute(app, removeDocumentationSourceRoute, async ({ params, req, reply }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireProject(db, principal, params.projectId, "project.manage", MANAGE_REFUSAL);
    const removed = await withTenant(db, { orgId, userId: principal.userId }, (tx) =>
      removeDocumentationSource(tx, params.projectId, params.sourceId),
    );
    if (!removed) throw new HttpError("not_found", "Documentation source not found");
    reply.code(204);
    return null;
  });
}
