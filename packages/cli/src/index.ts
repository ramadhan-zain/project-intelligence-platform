// pip-sync (T-049, FR-8.6, FR-3.2, FR-3.6; OQ-022): a CLI a repository, a script or Claude Code hooks call to push
// events to the platform with an integration token. Each command builds one envelope from what it is given and
// nothing else: it never reads files, diffs or the repository, and a hook sends only the hook's event and tool
// names, never tool input or output. Envelopes are checked against the contract before they are sent; a 503 or
// a network failure is retried with backoff.
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import {
  CANONICAL_TASK_STATUSES,
  type EventType,
  type IntakeEvent,
  parseEventIntakeBody,
} from "@pip/contracts";

export const CLI_NAME = "pip-sync";
/** The one release version (D-003), read from the package manifest: `src/` and `dist/` both sit next to it. */
export const CLI_VERSION = (createRequire(import.meta.url)("../package.json") as { version: string }).version;

/** Where and as whom to send: from the environment (`PIP_URL`, `PIP_TOKEN`, …). */
export interface Target {
  url: string;
  token: string;
  organizationId: string;
  projectId: string;
  repositoryId?: string;
}

export interface Io {
  env: NodeJS.ProcessEnv;
  stdin: () => Promise<string>;
  out: (line: string) => void;
  err: (line: string) => void;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
}

export class UsageError extends Error {
  override name = "UsageError";
}

export const USAGE = `Usage: ${CLI_NAME} <command> [options]

Commands
  publish-progress  --summary <text> [--task <id>] [--status <status>] [--details <text>]
  update-task       --task <id> --status <status>
  publish-summary   --task <id> --summary <text> [--file <path>]... [--commit <sha>]... [--pr <number>]
  hook              [--task <id>]   read a Claude Code hook event on stdin, publish its event and tool name

Options
  --event-id <id>   sender-unique id (default: a random one); a resend with the same id is a duplicate
  --dry-run         print the envelope instead of sending it

Environment
  PIP_URL                platform origin, e.g. https://pip.example.org
  PIP_TOKEN              integration token (shown once when the integration was created)
  PIP_ORGANIZATION_ID    organization of the token
  PIP_PROJECT_ID         project of the token
  PIP_REPOSITORY_ID      repository of the token, if it has one
  PIP_TASK               default for --task`;

const RETRY_DELAYS_MS = [500, 1000, 2000, 4000];

/** The target from the environment; every missing variable is named. */
export function targetFromEnv(env: NodeJS.ProcessEnv): Target {
  const missing = ["PIP_URL", "PIP_TOKEN", "PIP_ORGANIZATION_ID", "PIP_PROJECT_ID"].filter(
    (k) => !env[k]?.trim(),
  );
  if (missing.length > 0) throw new UsageError(`missing environment: ${missing.join(", ")}`);
  return {
    url: (env.PIP_URL as string).trim().replace(/\/+$/, ""),
    token: (env.PIP_TOKEN as string).trim(),
    organizationId: (env.PIP_ORGANIZATION_ID as string).trim(),
    projectId: (env.PIP_PROJECT_ID as string).trim(),
    repositoryId: env.PIP_REPOSITORY_ID?.trim() || undefined,
  };
}

interface Draft {
  eventType: EventType;
  sourceType: "cli" | "agent";
  sourceName: string;
  entity: { type: "task" | "note"; externalId: string };
  payload: Record<string, unknown>;
}

const OPTIONS = {
  task: { type: "string" },
  summary: { type: "string" },
  status: { type: "string" },
  details: { type: "string" },
  file: { type: "string", multiple: true },
  commit: { type: "string", multiple: true },
  pr: { type: "string" },
  "event-id": { type: "string" },
  "dry-run": { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>["values"];

function required(values: Values, name: "task" | "summary" | "status"): string {
  const value = values[name]?.trim();
  if (!value) throw new UsageError(`--${name} is required`);
  return value;
}

function status(value: string): string {
  if (!(CANONICAL_TASK_STATUSES as readonly string[]).includes(value)) {
    throw new UsageError(`--status must be one of ${CANONICAL_TASK_STATUSES.join(", ")}`);
  }
  return value;
}

/** What a Claude Code hook sends on stdin; only these two names are read, nothing else leaves the machine. */
function hookSummary(raw: string): string {
  let event: { hook_event_name?: unknown; tool_name?: unknown };
  try {
    event = JSON.parse(raw) as typeof event;
  } catch {
    throw new UsageError("hook: stdin is not a Claude Code hook event (JSON)");
  }
  const name = typeof event.hook_event_name === "string" ? event.hook_event_name : "unknown";
  const tool = typeof event.tool_name === "string" ? event.tool_name : null;
  if (name === "Stop" || name === "SubagentStop") return "Claude Code finished a turn";
  if (name === "SessionStart") return "Claude Code session started";
  if (name === "SessionEnd") return "Claude Code session ended";
  return tool ? `Claude Code ${name}: ${tool}` : `Claude Code ${name}`;
}

async function draft(command: string, values: Values, io: Io): Promise<Draft> {
  const task = values.task?.trim() || io.env.PIP_TASK?.trim() || undefined;
  switch (command) {
    case "publish-progress": {
      const payload: Record<string, unknown> = { summary: required(values, "summary") };
      if (task) payload.task_external_id = task;
      if (values.status) payload.status = status(values.status.trim());
      if (values.details) payload.details = values.details;
      return {
        eventType: "progress.published",
        sourceType: "cli",
        sourceName: CLI_NAME,
        entity: task
          ? { type: "task", externalId: task }
          : { type: "note", externalId: `progress:${randomUUID()}` },
        payload,
      };
    }
    case "update-task": {
      const id = task ?? required(values, "task");
      return {
        eventType: "task.updated",
        sourceType: "cli",
        sourceName: CLI_NAME,
        entity: { type: "task", externalId: id },
        payload: { status: status(required(values, "status")) },
      };
    }
    case "publish-summary": {
      const id = task ?? required(values, "task");
      const payload: Record<string, unknown> = {
        task_external_id: id,
        summary: required(values, "summary"),
        changed_files: values.file ?? [],
        commits: values.commit ?? [],
      };
      if (values.pr) {
        const pr = Number(values.pr);
        if (!Number.isInteger(pr) || pr < 1) throw new UsageError("--pr must be a pull request number");
        payload.pull_request = pr;
      }
      return {
        eventType: "implementation.summary",
        sourceType: "cli",
        sourceName: CLI_NAME,
        entity: { type: "task", externalId: id },
        payload,
      };
    }
    case "hook": {
      const payload: Record<string, unknown> = { summary: hookSummary(await io.stdin()) };
      if (task) payload.task_external_id = task;
      return {
        eventType: "progress.published",
        sourceType: "agent",
        sourceName: "claude-code",
        entity: task
          ? { type: "task", externalId: task }
          : { type: "note", externalId: `session:${randomUUID()}` },
        payload,
      };
    }
    default:
      throw new UsageError(`unknown command "${command}"`);
  }
}

/** The envelope for `draft`, checked against the event contract (the intake's own check). */
export function envelope(target: Target, d: Draft, eventId: string, now: Date): IntakeEvent {
  const candidate = {
    event_id: eventId,
    event_type: d.eventType,
    schema_version: 1,
    organization_id: target.organizationId,
    project_id: target.projectId,
    ...(target.repositoryId ? { repository_id: target.repositoryId } : {}),
    source: { type: d.sourceType, name: d.sourceName, adapter_version: CLI_VERSION },
    entity: { type: d.entity.type, external_id: d.entity.externalId },
    occurred_at: now.toISOString(),
    payload: d.payload,
  };
  const parsed = parseEventIntakeBody(candidate);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "envelope"}: ${i.message}`);
    throw new UsageError(`invalid event: ${issues.join("; ")}`);
  }
  return parsed.data[0] as IntakeEvent;
}

/** Sends one envelope; retries a 503 or a network failure with backoff. Answers the 202 body. */
export async function send(target: Target, event: IntakeEvent, io: Io): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    let res: Response | null = null;
    let failure: string;
    try {
      res = await io.fetch(`${target.url}/api/integrations/events`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${target.token}`,
          "content-type": "application/json",
          "user-agent": `${CLI_NAME}/${CLI_VERSION}`,
        },
        body: JSON.stringify(event),
      });
      if (res.status === 202) return res.json();
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      failure = `${res.status} ${body.error ?? ""}${body.message ? `: ${body.message}` : ""}`.trim();
      if (res.status !== 503) throw new Error(`refused: ${failure}`);
    } catch (err) {
      if (res && res.status !== 503) throw err;
      failure = res ? `503 unavailable` : `network: ${(err as Error).message}`;
    }
    const delay = RETRY_DELAYS_MS[attempt];
    if (delay === undefined) throw new Error(`gave up after ${attempt + 1} attempts: ${failure}`);
    io.err(`${CLI_NAME}: ${failure}; retrying in ${delay} ms`);
    await io.sleep(delay);
  }
}

/** Exit code of a usage error (EX_USAGE). Not 2: Claude Code reads a hook's exit code 2 as "block the session". */
export const EXIT_USAGE = 64;

/** Runs one command line; answers the exit code (0 sent, 1 refused or unreachable, 64 usage). */
export async function run(argv: string[], io: Io): Promise<number> {
  try {
    const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
    const [command] = positionals;
    if (values.help || !command) {
      io.out(USAGE);
      return values.help ? 0 : EXIT_USAGE;
    }
    const d = await draft(command, values, io);
    const target = values["dry-run"]
      ? {
          url: "",
          token: "",
          organizationId: io.env.PIP_ORGANIZATION_ID?.trim() || "00000000-0000-4000-8000-000000000000",
          projectId: io.env.PIP_PROJECT_ID?.trim() || "00000000-0000-4000-8000-000000000000",
          repositoryId: io.env.PIP_REPOSITORY_ID?.trim() || undefined,
        }
      : targetFromEnv(io.env);
    const event = envelope(target, d, values["event-id"]?.trim() || `${CLI_NAME}:${randomUUID()}`, io.now());
    if (values["dry-run"]) {
      io.out(JSON.stringify(event, null, 2));
      return 0;
    }
    const result = (await send(target, event, io)) as { accepted?: string[]; duplicates?: string[] };
    io.out(
      result.duplicates?.includes(event.event_id)
        ? `${event.event_type} ${event.event_id}: already sent`
        : `${event.event_type} ${event.event_id}: accepted`,
    );
    return 0;
  } catch (err) {
    if (err instanceof UsageError || (err as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")) {
      io.err(`${CLI_NAME}: ${(err as Error).message}\n\n${USAGE}`);
      return EXIT_USAGE;
    }
    io.err(`${CLI_NAME}: ${(err as Error).message}`);
    return 1;
  }
}

/** The real process's input and output. */
export function processIo(): Io {
  return {
    env: process.env,
    stdin: async () => {
      if (process.stdin.isTTY) return "";
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks).toString("utf8");
    },
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
    fetch: (input, init) => globalThis.fetch(input, init),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => new Date(),
  };
}
