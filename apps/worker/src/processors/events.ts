// The event processor (T-051, FR-9.1, FR-9.8, FR-9.9, ARCHITECTURE.md §4 step 3): loads a stored event,
// checks its payload, hands it to the processor of its type, and records the one sync result of the event,
// all in the job's tenant transaction. A processor writes records, version rows and conflicts and queues the
// realtime change in the same transaction. No step calls an LLM (NFR-3).
import {
  type CanonicalTaskUpdate,
  EventType,
  type GitBranchCreatedPayloadV1,
  type GitCommitCreatedPayloadV1,
  type GitPullRequestPayloadV1,
  type GitPushPayloadV1,
  type GitReleasePayloadV1,
  type ImplementationSummaryPayloadV1,
  upcastPayload,
} from "@pip/contracts";
import {
  getIntegrationConfiguration,
  getProjectEvent,
  getSyncResult,
  type ProjectEvent,
  recordSyncResult,
  type TenantTransaction,
} from "@pip/db";
import { AuthorityConfigError, type AuthorityTable, DEFAULT_AUTHORITY, withOverrides } from "@pip/domain";
import { isUuid, type JobHandler, JobRefusedError, type TenantJobData } from "../runtime/index.js";
import { processPullRequest } from "./git-pull-request.js";
import { processBranchCreated, processCommitCreated, processPush } from "./git-push.js";
import { processRelease, type ReleaseReaderFor } from "./git-release.js";
import { processImplementationSummary } from "./implementation-summary.js";
import type { Outcome } from "./outcome.js";
import { processTaskEvent } from "./tasks.js";

export { linkGitItem, linkTaskMentions } from "./task-links.js";

/** What an `events` job carries: the stored event to process (ARCHITECTURE.md §4 step 2). */
export interface EventJobData extends TenantJobData {
  project_id: string;
  event_id: string;
}

/** What a processor may reach beyond the database; the `events` queue's handler is given the worker's. */
export interface ProcessorPorts {
  /** The provider reader release detection lists a tag's commits with (T-044). */
  releaseReader?: ReleaseReaderFor;
}

type Processor = (
  tx: TenantTransaction,
  event: ProjectEvent,
  payload: unknown,
  table: AuthorityTable,
  ports: ProcessorPorts,
) => Promise<Outcome>;

const taskProcessor: Processor = (tx, event, payload, table) =>
  processTaskEvent(tx, event, payload as CanonicalTaskUpdate, table);

/** Event types this processor applies; the rest are `skipped` until their task adds one (OQ-115). */
const PROCESSORS: Partial<Record<EventType, Processor>> = {
  "task.created": taskProcessor,
  "task.updated": taskProcessor,
  "task.deleted": taskProcessor,
  // Git activity is not resolved against the authority table: the provider is its only source (FR-4.8).
  "git.branch_created": (tx, event, payload) =>
    processBranchCreated(tx, event, payload as GitBranchCreatedPayloadV1),
  "git.push": (tx, event, payload) => processPush(tx, event, payload as GitPushPayloadV1),
  "git.commit_created": (tx, event, payload) =>
    processCommitCreated(tx, event, payload as GitCommitCreatedPayloadV1),
  "git.pull_request": (tx, event, payload) =>
    processPullRequest(tx, event, payload as GitPullRequestPayloadV1),
  "git.release": (tx, event, payload, _table, ports) =>
    processRelease(tx, event, payload as GitReleasePayloadV1, ports.releaseReader),
  "implementation.summary": (tx, event, payload) =>
    processImplementationSummary(tx, event, payload as ImplementationSummaryPayloadV1),
};

/** The authority table for events of `integrationId`: the defaults with its overrides (OQ-090). */
async function authorityFor(tx: TenantTransaction, integrationId: string | null): Promise<AuthorityTable> {
  if (!integrationId) return DEFAULT_AUTHORITY;
  const configuration = (await getIntegrationConfiguration(tx, integrationId)) as {
    authority?: unknown;
  } | null;
  return withOverrides(DEFAULT_AUTHORITY, configuration?.authority);
}

/**
 * Processes one stored event and records its outcome. An event already processed is not processed again: the
 * same job delivered twice changes nothing (AC-6); only a `failed` one runs again, e.g. on replay.
 */
export async function processEvent(
  tx: TenantTransaction,
  event: ProjectEvent,
  ports: ProcessorPorts = {},
): Promise<Outcome> {
  const done = await getSyncResult(tx, event.id);
  if (done && done.result !== "failed") return done;
  const outcome = await decide(tx, event, ports);
  await recordSyncResult(tx, event, outcome.result, outcome.reason);
  return outcome;
}

async function decide(tx: TenantTransaction, event: ProjectEvent, ports: ProcessorPorts): Promise<Outcome> {
  const type = EventType.safeParse(event.eventType);
  const processor = type.success ? PROCESSORS[type.data] : undefined;
  if (!type.success || !processor) return { result: "skipped", reason: "unsupported_event_type" };

  // Retention (OQ-023) drops the payload of old events: nothing is left to apply.
  if (event.payload === null) return { result: "skipped", reason: "payload_dropped" };
  // An older supported version is upcast to the current one before it is applied (FR-9.15, T-057).
  const parsed = upcastPayload(type.data, event.schemaVersion, event.payload);
  if (!parsed.success && parsed.reason === "unsupported_schema_version") {
    return { result: "skipped", reason: "unsupported_schema_version" };
  }
  // Intake checked it; a payload that no longer parses will not parse on a retry either.
  if (!parsed.success) return { result: "failed", reason: "invalid_payload" };

  let table: AuthorityTable;
  try {
    table = await authorityFor(tx, event.integrationId);
  } catch (err) {
    if (err instanceof AuthorityConfigError)
      return { result: "failed", reason: `authority_config: ${err.message}` };
    throw err;
  }
  return processor(tx, event, parsed.payload, table, ports);
}

/** The `events` queue handler: refuses a job without a stored event of its organization. */
export function createEventJobHandler(ports: ProcessorPorts = {}): JobHandler<EventJobData> {
  return async ({ job, tx }) => {
    if (!isUuid(job.data.event_id)) {
      throw new JobRefusedError("job refused: event_id is missing or not a UUID");
    }
    const event = await getProjectEvent(tx, job.data.event_id);
    if (!event) throw new JobRefusedError(`job refused: event ${job.data.event_id} not found`);
    return processEvent(tx, event, ports);
  };
}

/** The handler without provider access: a `git.release` that needs the provider fails until replayed. */
export const handleEventJob: JobHandler<EventJobData> = createEventJobHandler();
