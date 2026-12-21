// Event intake (T-037, FR-9.3–FR-9.7, FR-3.6, NFR-7): `POST /api/integrations/events`. Authenticates the
// integration token, validates the envelopes, checks them against the token's organization, project and
// repository, stores the raw events deduplicated and enqueues them, answering per event-envelope-contract.md.
// Error codes are the event contract's, not the REST ones (OQ-116); paused integrations (OQ-117), repository
// scope (OQ-118) and enqueue failures (OQ-119) as the open questions say.
import { type IntakeEvent, parseEventIntakeBody } from "@pip/contracts";
import {
  type Database,
  getIntegration,
  type IntegrationTokenGrant,
  listUnqueuedEvents,
  markEventsEnqueued,
  type NewProjectEvent,
  type ProjectEvent,
  recordEvents,
  resolveIntegrationToken,
  withTenant,
} from "@pip/db";
import type { FastifyError, FastifyInstance } from "fastify";

/** What one `events` job carries (apps/worker `EventJobData`). */
export interface EventJob {
  organization_id: string;
  project_id: string;
  event_id: string;
}

/** Adds one `events` job per event, with the event id as job id so a second add of one event adds nothing. */
export type EnqueueEvents = (jobs: EventJob[]) => Promise<void>;

export interface IntegrationEventDeps {
  db: Database;
  enqueue: EnqueueEvents;
}

interface Issue {
  field: string;
  message: string;
}

const STATUS = {
  validation: 400,
  unauthenticated: 401,
  forbidden: 403,
  unavailable: 503,
  internal: 500,
} as const;
type IntakeErrorCode = keyof typeof STATUS;

class IntakeError extends Error {
  constructor(
    readonly code: IntakeErrorCode,
    message: string,
    readonly issues?: Issue[],
  ) {
    super(message);
    this.name = "IntakeError";
  }
}

// postgres.js and Node connection errors, and the SQLSTATEs of a lost or refused connection (class 08, 57P01–03).
const CONNECTION_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "CONNECT_TIMEOUT",
  "CONNECTION_CLOSED",
  "CONNECTION_ENDED",
  "CONNECTION_DESTROYED",
  "57P01",
  "57P02",
  "57P03",
]);

/** True when the error, or one it wraps, says PostgreSQL cannot be reached: the sender should retry. */
export function isDatabaseUnavailable(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; current && depth < 5; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && (CONNECTION_CODES.has(code) || code.startsWith("08"))) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

function toIntakeError(err: unknown): { status: number; body: Record<string, unknown> } {
  if (err instanceof IntakeError) {
    const body = { error: err.code, message: err.message, ...(err.issues ? { issues: err.issues } : {}) };
    return { status: STATUS[err.code], body };
  }
  if (isDatabaseUnavailable(err)) {
    return {
      status: 503,
      body: { error: "unavailable", message: "The database is unavailable; retry later" },
    };
  }
  const status = (err as FastifyError).statusCode;
  // Wrong content type, empty or oversized body: refused before the handler, still a validation error.
  if (status !== undefined && status >= 400 && status < 500) {
    return { status: 400, body: { error: "validation", message: (err as Error).message } };
  }
  return { status: 500, body: { error: "internal", message: "Internal server error" } };
}

async function authenticate(db: Database, header: string | undefined): Promise<IntegrationTokenGrant> {
  const presented = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "")?.[1];
  const grant = presented ? await resolveIntegrationToken(db, presented) : null;
  if (!grant) throw new IntakeError("unauthenticated", "A valid integration token is required");
  return grant;
}

/** jsonb and text columns refuse the NUL character: an issue for each string (or key) holding one. */
function nulIssues(value: unknown, path: (string | number)[], out: Issue[]): Issue[] {
  const field = (p: (string | number)[]) => (p.length ? p.join(".") : "body");
  const message = "must not contain the NUL character (\\u0000)";
  if (typeof value === "string") {
    if (value.includes("\u0000")) out.push({ field: field(path), message });
  } else if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) nulIssues(item, [...path, i], out);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if (key.includes("\u0000")) out.push({ field: field(path), message: `key ${message}` });
      nulIssues(item, [...path, key], out);
    }
  }
  return out;
}

/** The events of a body `parseEventIntakeBody` accepted, as received (their payloads are stored unchanged). */
function receivedEvents(body: unknown): Record<string, unknown>[] {
  const record = body as Record<string, unknown>;
  return "events" in record ? (record.events as Record<string, unknown>[]) : [record];
}

function toNewEvent(
  event: IntakeEvent,
  received: Record<string, unknown>,
  grant: IntegrationTokenGrant,
  rawText: string,
): NewProjectEvent {
  return {
    organizationId: grant.organizationId,
    projectId: grant.projectId,
    repositoryId: event.repository_id ?? null,
    integrationId: grant.integrationId,
    eventType: event.event_type,
    schemaVersion: event.schema_version,
    sourceType: event.source.type,
    sourceName: event.source.name,
    adapterVersion: event.source.adapter_version ?? null,
    entityType: event.entity.type,
    entityExternalId: event.entity.external_id,
    externalEventId: event.event_id,
    occurredAt: new Date(event.occurred_at),
    sequence: event.sequence ?? null,
    payload: received.payload as Record<string, unknown>,
    rawText,
  };
}

export function registerIntegrationEventRoutes(
  app: FastifyInstance,
  { db, enqueue }: IntegrationEventDeps,
): void {
  app.register(async (scope) => {
    // The body is kept as received: its hash is stored with the events and payloads are stored unchanged (FR-9.7).
    // JSON only, as the contract says: any other content type is refused (400, through the error handler).
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) =>
      done(null, body),
    );
    scope.setErrorHandler((err, req, reply) => {
      const { status, body } = toIntakeError(err);
      if (status === 500) req.log.error({ err }, "event intake failed");
      return reply.code(status).send(body);
    });

    scope.post("/api/integrations/events", async (req, reply) => {
      const grant = await authenticate(db, req.headers.authorization);

      const rawText = req.body as string;
      let body: unknown;
      try {
        body = JSON.parse(rawText);
      } catch {
        throw new IntakeError("validation", "The body is not valid JSON");
      }
      const parsed = parseEventIntakeBody(body);
      if (!parsed.success) {
        const issues = parsed.error.issues.map((i) => ({
          field: i.path.map(String).join("."),
          message: i.message,
        }));
        throw new IntakeError("validation", "Invalid event", issues);
      }
      const nul = nulIssues(body, [], []);
      if (nul.length > 0) throw new IntakeError("validation", "Invalid event", nul);
      const events = parsed.data;
      const received = receivedEvents(body);

      // A token sends for its own organization and project only (FR-9.5, NFR-7).
      if (
        events.some((e) => e.organization_id !== grant.organizationId || e.project_id !== grant.projectId)
      ) {
        throw new IntakeError("forbidden", "The token may not send events for this organization or project");
      }

      const tenant = { orgId: grant.organizationId, userId: null };
      const { stored, duplicates, unqueued } = await withTenant(db, tenant, async (tx) => {
        const integration = await getIntegration(tx, grant.integrationId);
        if (!integration || integration.status === "paused") {
          throw new IntakeError("forbidden", "The integration is paused");
        }
        if (events.some((e) => e.repository_id != null && e.repository_id !== integration.repositoryId)) {
          throw new IntakeError("forbidden", "The token may not send events for this repository");
        }
        const recorded = await recordEvents(
          tx,
          events.map((e, i) => toNewEvent(e, received[i] as Record<string, unknown>, grant, rawText)),
        );
        const repeated = new Set(recorded.duplicates);
        const keys = events
          .filter((e) => repeated.has(e.event_id))
          .map((e) => ({ sourceName: e.source.name, externalEventId: e.event_id }));
        return { ...recorded, unqueued: await listUnqueuedEvents(tx, grant.integrationId, keys) };
      });

      // Stored first, queued second: a queue failure loses no event, it stays unqueued (OQ-119).
      const toQueue = [
        ...new Map([...stored, ...unqueued].map((e): [string, ProjectEvent] => [e.id, e])).values(),
      ];
      if (toQueue.length > 0) {
        const ids = toQueue.map((e) => e.id);
        try {
          await enqueue(
            toQueue.map((e) => ({
              organization_id: e.organizationId,
              project_id: e.projectId,
              event_id: e.id,
            })),
          );
          await withTenant(db, tenant, (tx) => markEventsEnqueued(tx, ids));
        } catch (err) {
          req.log.warn({ err, events: ids.length }, "events stored but not marked enqueued");
        }
      }

      reply.code(202);
      return { accepted: stored.map((e) => e.externalEventId), duplicates };
    });
  });
}
