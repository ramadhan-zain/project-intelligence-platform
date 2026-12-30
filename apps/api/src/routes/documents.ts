// Documents, versions, diff, restore and delete (T-035, FR-11.1, FR-11.2, FR-11.4, FR-11.5; R-22 – R-24).
// Reading needs `document.read` with the document's own visibility (`private` = its creator only, OQ-045); a
// document the caller may not read is `404`, whether or not it exists. Native documents (`origin = platform`) are
// written with `document.write`; restore and delete also need the creator or `project.manage`. Any other origin
// belongs to its source: writes answer `422 source_owned`. Every write queues `document.published`.
import {
  acceptDocumentRoute,
  createDocumentRoute,
  DOCUMENT_EDITABLE_FIELDS,
  type Document as DocumentBody,
  type DocumentDetail,
  type DocumentVersion as DocumentVersionBody,
  deleteDocumentRoute,
  diffDocumentRoute,
  getDocumentRoute,
  getDocumentVersionRoute,
  listDocumentsRoute,
  listDocumentVersionsRoute,
  parseSort,
  restoreDocumentVersionRoute,
  updateDocumentRoute,
} from "@pip/contracts";
import {
  acceptAgentDocument,
  createDocument,
  type Database,
  type DocumentReach,
  type DocumentVersionEntry,
  type DocumentView,
  deleteDocument,
  findDocumentScope,
  getDocumentVersion,
  getDocumentView,
  listDocumentLinks,
  listDocuments,
  listDocumentVersions,
  notifyProjectChange,
  recordAudit,
  restoreDocumentVersion,
  type TenantTransaction,
  updateDocument,
  VersionConflictError,
  withTenant,
} from "@pip/db";
import { can, DOCUMENT_VISIBILITIES, type DocumentVisibility } from "@pip/domain";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { diffLines } from "../lib/diff.js";
import { decodeCursor, ifMatchVersion, nextCursor } from "../lib/http.js";
import { type ProjectStanding, requireProject } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";
import { agentMark, assertPerson } from "../services/tasks.js";

export interface DocumentDeps {
  db: Database;
}

const WRITE_REFUSAL = "Your project role does not allow writing documents";
const RESTORE_REFUSAL = "Only the document's creator or a project manager restores or deletes it";
const NATIVE_ORIGIN = "platform";

const tenant = (principal: Principal, orgId: string) => ({ orgId, userId: principal.userId });
const documentNotFound = () => new HttpError("not_found", "Document not found");
const iso = (d: Date) => d.toISOString();

export const readable = (s: ProjectStanding, visibility: string, createdBy: string | null) =>
  can(s.actor, "document.read", {
    ...s.resource,
    document: { visibility: visibility as DocumentVisibility, createdBy },
  });

/** The visibilities the caller reads in the project, through the same evaluator as one document. */
export function reachOf(s: ProjectStanding): DocumentReach {
  return {
    visibilities: DOCUMENT_VISIBILITIES.filter((v) => v !== "private" && readable(s, v, null)),
    privateOf: readable(s, "private", s.actor.userId) ? s.actor.userId : null,
  };
}

interface Rights {
  write: boolean;
  /** Restore and delete (S-10: the document's creator or a manager). */
  restore: boolean;
}

function rightsOn(s: ProjectStanding, view: DocumentView): Rights {
  const native = view.document.origin === NATIVE_ORIGIN;
  const write = native && can(s.actor, "document.write", s.resource);
  const owner = view.document.createdBy === s.actor.userId || can(s.actor, "project.manage", s.resource);
  return { write, restore: write && owner };
}

function toDocumentBody(view: DocumentView, rights: Rights): DocumentBody {
  const d = view.document;
  return {
    id: d.id,
    project_id: d.projectId,
    title: d.title,
    type: d.type as DocumentBody["type"],
    format: d.format as DocumentBody["format"],
    origin: d.origin as DocumentBody["origin"],
    generator: d.generator,
    visibility: d.visibility as DocumentBody["visibility"],
    repository: view.repository,
    source_path: d.sourcePath,
    source_url: d.sourceUrl,
    created_by: view.createdBy,
    updated_by: view.updatedBy,
    editable_fields: rights.write ? [...DOCUMENT_EDITABLE_FIELDS] : [],
    can_restore: rights.restore,
    agent: d.origin === "agent" ? agentMark(d.createdAt, d.acceptedAt, d.acceptedBy) : null,
    version: d.version,
    created_at: iso(d.createdAt),
    updated_at: iso(d.updatedAt),
  };
}

async function readDetail(
  tx: TenantTransaction,
  s: ProjectStanding,
  documentId: string,
): Promise<DocumentDetail | null> {
  const view = await getDocumentView(tx, documentId);
  if (!view) return null;
  const d = view.document;
  const links = await listDocumentLinks(tx, documentId);
  return {
    ...toDocumentBody(view, rightsOn(s, view)),
    content: d.content,
    source_branch: d.sourceBranch,
    source_commit: d.sourceCommit,
    source_reference: d.sourceReference,
    links: links.map((l) => ({ entity_type: l.entityType, entity_id: l.entityId })),
  };
}

function toVersionBody(v: DocumentVersionEntry): DocumentVersionBody {
  return {
    version: v.version,
    title: v.title,
    changed_fields: v.changedFields,
    source_commit: v.sourceCommit,
    actor: v.changedBy
      ? { type: "user", id: v.changedBy.id, name: v.changedBy.name }
      : { type: "system", id: null, name: null },
    created_at: iso(v.createdAt),
  };
}

const toVersionDetail = (v: DocumentVersionEntry) => ({ ...toVersionBody(v), content: v.content });

function notifyDocument(
  tx: TenantTransaction,
  doc: { id: string; projectId: string },
  change: "created" | "updated" | "deleted",
) {
  return notifyProjectChange(tx, {
    type: "document.published",
    entity_type: "document",
    entity_id: doc.id,
    project_id: doc.projectId,
    change,
    occurred_at: new Date().toISOString(),
  });
}

/** The caller's standing on a document they may read, and the document; else `404`. */
async function requireDocument(db: Database, principal: Principal, documentId: string) {
  const scope = await findDocumentScope(db, principal.userId, documentId);
  if (!scope) throw documentNotFound();
  let standing: ProjectStanding;
  try {
    standing = await requireProject(db, principal, scope.projectId);
  } catch (err) {
    if (err instanceof HttpError && err.code === "not_found") throw documentNotFound();
    throw err;
  }
  const view = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
    getDocumentView(tx, documentId),
  );
  if (!view || !readable(standing, view.document.visibility, view.document.createdBy)) {
    throw documentNotFound();
  }
  return { standing, view, rights: rightsOn(standing, view) };
}

/** A native document the caller may write; a synchronized one is `422 source_owned`. */
function assertWritable(view: DocumentView, rights: Rights, refusal = WRITE_REFUSAL): void {
  if (view.document.origin !== NATIVE_ORIGIN) {
    throw new HttpError("source_owned", `This document is owned by its source (${view.document.origin})`);
  }
  if (!rights.write) throw new HttpError("forbidden", refusal);
}

export function registerDocumentRoutes(app: FastifyInstance, { db }: DocumentDeps): void {
  registerRoute(app, listDocumentsRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId);
    const offset = decodeCursor(query.cursor);
    const repositories = query.repository;
    const { items, total } = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      listDocuments(tx, params.projectId, reachOf(standing), {
        q: query.q,
        types: query.type,
        origins: query.origin,
        repositoryIds: repositories?.filter((r) => r !== "platform"),
        platform: repositories?.includes("platform"),
        sort: parseSort(query.sort),
        offset,
        limit: query.limit,
      }),
    );
    return {
      items: items.map((v) => toDocumentBody(v, rightsOn(standing, v))),
      next_cursor: nextCursor(offset, items.length, total),
      total,
    };
  });

  registerRoute(app, createDocumentRoute, async ({ params, body, req, reply }) => {
    const principal = req.principal as Principal;
    const standing = await requireProject(db, principal, params.projectId, "document.write", WRITE_REFUSAL);
    const detail = await withTenant(db, tenant(principal, standing.orgId), async (tx) => {
      const doc = await createDocument(tx, {
        organizationId: standing.orgId,
        projectId: params.projectId,
        title: body.title,
        type: body.type,
        format: "markdown",
        content: body.content,
        visibility: body.visibility,
        origin: NATIVE_ORIGIN,
      });
      await notifyDocument(tx, doc, "created");
      return readDetail(tx, standing, doc.id);
    });
    reply.code(201);
    return detail as DocumentDetail;
  });

  registerRoute(app, getDocumentRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const { standing } = await requireDocument(db, principal, params.documentId);
    const detail = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      readDetail(tx, standing, params.documentId),
    );
    if (!detail) throw documentNotFound();
    return detail;
  });

  registerRoute(app, acceptDocumentRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    assertPerson(principal);
    const { standing } = await requireDocument(db, principal, params.documentId);
    if (!can(standing.actor, "document.write", standing.resource)) {
      throw new HttpError("forbidden", "Your project role does not allow accepting documents");
    }
    return withTenant(db, tenant(principal, standing.orgId), async (tx) => {
      const result = await acceptAgentDocument(tx, params.documentId, principal.userId);
      if (!result) throw documentNotFound();
      if (result.accepted) {
        await recordAudit(tx, {
          action: "document.accepted",
          targetType: "document",
          targetId: params.documentId,
          projectId: result.document.projectId,
          after: { accepted_at: result.document.acceptedAt?.toISOString() ?? null },
        });
        await notifyDocument(tx, result.document, "updated");
      }
      return (await readDetail(tx, standing, params.documentId)) as DocumentDetail;
    });
  });

  registerRoute(app, updateDocumentRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const { standing, view, rights } = await requireDocument(db, principal, params.documentId);
    assertWritable(view, rights);
    const version = ifMatchVersion(req);
    const ctx = tenant(principal, standing.orgId);
    try {
      return await withTenant(db, ctx, async (tx) => {
        const updated = await updateDocument(
          tx,
          params.documentId,
          { title: body.title, type: body.type, content: body.content, visibility: body.visibility },
          { expectedVersion: version },
        );
        if (!updated) throw documentNotFound();
        if (updated.version !== view.document.version) await notifyDocument(tx, updated, "updated");
        return (await readDetail(tx, standing, params.documentId)) as DocumentDetail;
      });
    } catch (err) {
      if (err instanceof VersionConflictError) {
        const current = await withTenant(db, ctx, (tx) => readDetail(tx, standing, params.documentId));
        throw new HttpError("version_conflict", "The document changed since you read it", { current });
      }
      throw err;
    }
  });

  registerRoute(app, deleteDocumentRoute, async ({ params, req, reply }) => {
    const principal = req.principal as Principal;
    const { standing, view, rights } = await requireDocument(db, principal, params.documentId);
    assertWritable(view, rights, RESTORE_REFUSAL);
    if (!rights.restore) throw new HttpError("forbidden", RESTORE_REFUSAL);
    await withTenant(db, tenant(principal, standing.orgId), async (tx) => {
      if (!(await deleteDocument(tx, params.documentId))) throw documentNotFound();
      await notifyDocument(tx, view.document, "deleted");
    });
    reply.code(204);
    return null;
  });

  registerRoute(app, listDocumentVersionsRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const { standing } = await requireDocument(db, principal, params.documentId);
    const offset = decodeCursor(query.cursor);
    const { items, total } = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      listDocumentVersions(tx, params.documentId, { offset, limit: query.limit }),
    );
    return { items: items.map(toVersionBody), next_cursor: nextCursor(offset, items.length, total), total };
  });

  registerRoute(app, getDocumentVersionRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const { standing } = await requireDocument(db, principal, params.documentId);
    const version = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      getDocumentVersion(tx, params.documentId, params.version),
    );
    if (!version) throw new HttpError("not_found", "Version not found");
    return toVersionDetail(version);
  });

  registerRoute(app, diffDocumentRoute, async ({ params, query, req }) => {
    const principal = req.principal as Principal;
    const { standing } = await requireDocument(db, principal, params.documentId);
    const [from, to] = await withTenant(db, tenant(principal, standing.orgId), (tx) =>
      Promise.all([
        getDocumentVersion(tx, params.documentId, query.from),
        getDocumentVersion(tx, params.documentId, query.to),
      ]),
    );
    if (!from || !to) throw new HttpError("not_found", "Version not found");
    return {
      from: toVersionDetail(from),
      to: toVersionDetail(to),
      lines: diffLines(from.content, to.content),
    };
  });

  registerRoute(app, restoreDocumentVersionRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const { standing, view, rights } = await requireDocument(db, principal, params.documentId);
    assertWritable(view, rights, RESTORE_REFUSAL);
    if (!rights.restore) throw new HttpError("forbidden", RESTORE_REFUSAL);
    return withTenant(db, tenant(principal, standing.orgId), async (tx) => {
      const restored = await restoreDocumentVersion(tx, params.documentId, params.version);
      if (!restored) throw new HttpError("not_found", "Version not found");
      if (restored.version !== view.document.version) await notifyDocument(tx, restored, "updated");
      return (await readDetail(tx, standing, params.documentId)) as DocumentDetail;
    });
  });
}
