// `GET /api/events/stream?project_id=` (T-038, FR-9.13, FR-9.14, NFR-17; rest-api-contract.md §SSE). Opening
// needs `project.read`; every message is checked again against the session and the caller's current grants,
// with the read action of its entity (OQ-083, OQ-085). A member of an organization the project is shared with
// opens it through the live share and gets only what the share shows: tasks with `task_visibility`, shared
// documents with `document_visibility`, milestones; never pull requests, requirements or QA results (BR-014,
// OQ-169). A revoked share ends the stream at the next message (AC-28).
import { type ChangeEntityType, type ProjectChangeNotice, streamProjectChangesRoute } from "@pip/contracts";
import {
  type Database,
  getDocumentAccess,
  isApiTokenLive,
  isSessionActive,
  portalDocumentVisible,
  withShare,
  withTenant,
} from "@pip/db";
import { type Action, can, type DocumentVisibility } from "@pip/domain";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { requireProject, requireShare } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";
import { ChangeHub, type Sql } from "./hub.js";

export const HEARTBEAT_MS = 25_000;

export interface StreamDeps {
  db: Database;
  /** The app-role pool; the hub opens its own LISTEN connection from it. */
  sql: Sql;
  /** Interval of the keep-alive comment; 25 s by contract, shorter in tests. */
  heartbeatMs?: number;
}

const READ_ACTION: Record<ChangeEntityType, Action> = {
  task: "task.read",
  document: "document.read",
  pull_request: "project.read",
  requirement: "requirement.read",
  qa_result: "project.read",
  milestone: "project.read",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `send` the message, `skip` it (the caller may not read this entity), or `end` the stream (OQ-083). */
type Verdict = "send" | "skip" | "end";

/** The session still exists, or the API token is still live (NFR-17). */
async function isPrincipalLive(db: Database, principal: Principal): Promise<boolean> {
  const { token, sessionId } = principal;
  if (token) {
    return withTenant(db, { orgId: token.organizationId, userId: principal.userId }, (tx) =>
      isApiTokenLive(tx, token.id),
    );
  }
  return sessionId !== null && isSessionActive(db, sessionId);
}

/** What a share member is sent (OQ-169): entities the portal shows, nothing internal. */
const SHARE_READ_ACTION: Partial<Record<ChangeEntityType, Action>> = {
  task: "task.read",
  document: "document.read",
  milestone: "project.read",
};

async function shareVerdict(
  db: Database,
  principal: Principal,
  notice: ProjectChangeNotice,
): Promise<Verdict> {
  let standing: Awaited<ReturnType<typeof requireShare>>;
  try {
    standing = await requireShare(db, principal, notice.project_id);
  } catch (err) {
    if (err instanceof HttpError) return "end";
    throw err;
  }
  const action = SHARE_READ_ACTION[notice.entity_type];
  if (!action) return "skip";
  if (action !== "document.read") return can(standing.actor, action, standing.resource) ? "send" : "skip";
  if (!UUID.test(notice.entity_id)) return "skip";
  const tenant = { orgId: standing.orgId, userId: principal.userId, projectId: notice.project_id };
  const projectId = await withShare(db, tenant, (tx) => portalDocumentVisible(tx, notice.entity_id));
  if (projectId !== notice.project_id) return "skip";
  const resource = { ...standing.resource, document: { visibility: "shared" as const, createdBy: null } };
  return can(standing.actor, "document.read", resource) ? "send" : "skip";
}

async function verdictFor(
  db: Database,
  principal: Principal,
  notice: ProjectChangeNotice,
  viaShare: boolean,
): Promise<Verdict> {
  if (!(await isPrincipalLive(db, principal))) return "end";
  if (viaShare) return shareVerdict(db, principal, notice);
  let standing: Awaited<ReturnType<typeof requireProject>>;
  try {
    standing = await requireProject(db, principal, notice.project_id);
  } catch (err) {
    if (err instanceof HttpError) return "end";
    throw err;
  }
  const action = READ_ACTION[notice.entity_type];
  if (action !== "document.read") return can(standing.actor, action, standing.resource) ? "send" : "skip";

  if (!UUID.test(notice.entity_id)) return "skip";
  const doc = await withTenant(db, { orgId: standing.orgId, userId: principal.userId }, (tx) =>
    getDocumentAccess(tx, notice.entity_id),
  );
  if (!doc || doc.projectId !== notice.project_id) return "skip";
  const resource = {
    ...standing.resource,
    document: { visibility: doc.visibility as DocumentVisibility, createdBy: doc.createdBy },
  };
  return can(standing.actor, "document.read", resource) ? "send" : "skip";
}

function message(notice: ProjectChangeNotice): string {
  const { type, ...data } = notice;
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function registerStreamRoutes(app: FastifyInstance, deps: StreamDeps): void {
  const { db } = deps;
  const heartbeatMs = deps.heartbeatMs ?? HEARTBEAT_MS;
  const hub = new ChangeHub(deps.sql, app.log);
  const open = new Set<() => void>();

  // Open streams would keep the server from closing.
  app.addHook("preClose", async () => {
    for (const end of [...open]) end();
  });
  app.addHook("onClose", async () => hub.stop());

  registerRoute(app, streamProjectChangesRoute, async ({ query, req, reply }) => {
    const principal = req.principal as Principal;
    const projectId = query.project_id;
    let viaShare = false;
    try {
      await requireProject(db, principal, projectId);
    } catch (err) {
      if (!(err instanceof HttpError && err.code === "not_found")) throw err;
      await requireShare(db, principal, projectId);
      viaShare = true;
    }
    await hub.start();

    reply.hijack();
    const res = reply.raw;
    // Headers set before the hijack, e.g. a refreshed session cookie.
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) res.setHeader(name, typeof value === "number" ? String(value) : value);
    }
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    });
    res.write(": connected\n\n");

    let ended = false;
    let queue = Promise.resolve();
    // One message at a time, in notification order.
    const unsubscribe = hub.subscribe(projectId, (notice) => {
      queue = queue
        .then(async () => {
          if (ended) return;
          const verdict = await verdictFor(db, principal, notice, viaShare);
          if (ended) return;
          if (verdict === "end") end();
          else if (verdict === "send") res.write(message(notice));
        })
        .catch((err) => {
          req.log.error({ err }, "project change delivery failed");
          end();
        });
    });
    const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), heartbeatMs);

    function end(): void {
      if (ended) return;
      ended = true;
      unsubscribe();
      clearInterval(heartbeat);
      open.delete(end);
      res.end();
    }
    open.add(end);
    res.on("close", end);
    return undefined as never;
  });
}
