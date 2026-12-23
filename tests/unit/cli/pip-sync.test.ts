// pip-sync (T-049, FR-8.6, FR-3.6, OQ-022): each command posts one envelope the intake accepts, a 503 or a network
// failure is retried with backoff, a refusal is not, and nothing beyond what the command names is sent.
import { readFileSync } from "node:fs";
import { CLI_NAME, CLI_VERSION, EXIT_USAGE, type Io, run } from "@pip/cli";
import { parseEventIntakeBody } from "@pip/contracts";
import { describe, expect, it } from "vitest";

const ORG = "6f1c2a8e-3b0d-4c1e-9a7f-2d5e8b4c1a01";
const PROJECT = "6f1c2a8e-3b0d-4c1e-9a7f-2d5e8b4c1a02";
const REPO = "6f1c2a8e-3b0d-4c1e-9a7f-2d5e8b4c1a03";
const ENV = {
  PIP_URL: "https://pip.example.test/",
  PIP_TOKEN: "pit_abc",
  PIP_ORGANIZATION_ID: ORG,
  PIP_PROJECT_ID: PROJECT,
  PIP_REPOSITORY_ID: REPO,
};

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function harness(responses: (number | Error)[], env: NodeJS.ProcessEnv = ENV, stdin = "") {
  const sent: Sent[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const slept: number[] = [];
  const io: Io = {
    env,
    stdin: async () => stdin,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    sleep: async (ms) => {
      slept.push(ms);
    },
    now: () => new Date("2026-12-23T10:00:00Z"),
    fetch: (async (url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      sent.push({ url, headers: init.headers as Record<string, string>, body });
      const next = responses.shift() ?? 202;
      if (next instanceof Error) throw next;
      const json =
        next === 202
          ? { accepted: [body.event_id], duplicates: [] }
          : { error: next === 503 ? "unavailable" : "forbidden" };
      return new Response(JSON.stringify(json), { status: next });
    }) as typeof fetch,
  };
  return { io, sent, out, err, slept };
}

describe("publish-progress", () => {
  it("posts a valid progress.published envelope with the integration token", async () => {
    const h = harness([202]);
    const code = await run(
      ["publish-progress", "--task", "TASK-1", "--summary", "Sign-in form done", "--status", "in_review"],
      h.io,
    );
    expect(code).toBe(0);
    expect(h.sent).toHaveLength(1);
    const [req] = h.sent;
    expect(req?.url).toBe("https://pip.example.test/api/integrations/events");
    expect(req?.headers).toMatchObject({
      authorization: "Bearer pit_abc",
      "content-type": "application/json",
      "user-agent": `${CLI_NAME}/${CLI_VERSION}`,
    });
    expect(parseEventIntakeBody(req?.body).success).toBe(true);
    expect(req?.body).toMatchObject({
      event_type: "progress.published",
      schema_version: 1,
      organization_id: ORG,
      project_id: PROJECT,
      repository_id: REPO,
      source: { type: "cli", name: "pip-sync", adapter_version: CLI_VERSION },
      entity: { type: "task", external_id: "TASK-1" },
      occurred_at: "2026-12-23T10:00:00.000Z",
      payload: { task_external_id: "TASK-1", summary: "Sign-in form done", status: "in_review" },
    });
    expect(h.out).toEqual([`progress.published ${req?.body.event_id}: accepted`]);
  });

  it("retries on 503 and on a network failure, with backoff, then succeeds", async () => {
    const h = harness([503, new TypeError("fetch failed"), 503, 202]);
    expect(await run(["publish-progress", "--summary", "still going"], h.io)).toBe(0);
    expect(h.sent).toHaveLength(4);
    expect(h.slept).toEqual([500, 1000, 2000]);
    // The same envelope each time, so the platform keeps it once (FR-9.6).
    expect(new Set(h.sent.map((s) => s.body.event_id)).size).toBe(1);
    expect(h.sent[0]?.body.entity).toMatchObject({ type: "note" });
  });

  it("gives up after five attempts", async () => {
    const h = harness([503, 503, 503, 503, 503]);
    expect(await run(["publish-progress", "--summary", "x"], h.io)).toBe(1);
    expect(h.sent).toHaveLength(5);
    expect(h.err.at(-1)).toMatch(/gave up after 5 attempts: 503/);
  });

  it("does not retry a refusal", async () => {
    const h = harness([403]);
    expect(await run(["publish-progress", "--summary", "x"], h.io)).toBe(1);
    expect(h.sent).toHaveLength(1);
    expect(h.err).toEqual(["pip-sync: refused: 403 forbidden"]);
  });
});

describe("other commands", () => {
  it("update-task sends the status only, task from PIP_TASK", async () => {
    const h = harness([202], { ...ENV, PIP_TASK: "TASK-9" });
    expect(await run(["update-task", "--status", "done"], h.io)).toBe(0);
    expect(h.sent[0]?.body).toMatchObject({
      event_type: "task.updated",
      entity: { type: "task", external_id: "TASK-9" },
      payload: { status: "done" },
    });
  });

  it("publish-summary sends the files, commits and pull request it is given", async () => {
    const h = harness([202]);
    const sha = "a".repeat(40);
    const args = ["publish-summary", "--task", "TASK-2", "--summary", "Reset flow", "--file", "src/a.ts"];
    expect(await run([...args, "--file", "src/b.ts", "--commit", sha, "--pr", "7"], h.io)).toBe(0);
    expect(h.sent[0]?.body).toMatchObject({
      event_type: "implementation.summary",
      payload: {
        task_external_id: "TASK-2",
        summary: "Reset flow",
        changed_files: ["src/a.ts", "src/b.ts"],
        commits: [sha],
        pull_request: 7,
      },
    });
  });

  it("--event-id makes a resend a duplicate", async () => {
    const h = harness([202]);
    await run(["publish-progress", "--summary", "x", "--event-id", "run-42"], h.io);
    expect(h.sent[0]?.body.event_id).toBe("run-42");
  });

  it("--dry-run prints the envelope and sends nothing", async () => {
    const h = harness([], {});
    expect(await run(["publish-progress", "--summary", "x", "--dry-run"], h.io)).toBe(0);
    expect(h.sent).toEqual([]);
    expect(JSON.parse(h.out[0] as string)).toMatchObject({ event_type: "progress.published" });
  });
});

describe("hook (Claude Code)", () => {
  const event = {
    session_id: "s-1",
    transcript_path: "/home/dev/.claude/projects/x/s-1.jsonl",
    cwd: "/home/dev/secret-repo",
    hook_event_name: "PostToolUse",
    tool_name: "Edit",
    tool_input: { file_path: "src/secret.ts", old_string: "password = 1", new_string: "password = 2" },
    tool_response: { success: true },
  };

  it("publishes the hook's event and tool name as agent progress, nothing else", async () => {
    const h = harness([202], { ...ENV, PIP_TASK: "TASK-3" }, JSON.stringify(event));
    expect(await run(["hook"], h.io)).toBe(0);
    const body = h.sent[0]?.body;
    expect(body).toMatchObject({
      event_type: "progress.published",
      source: { type: "agent", name: "claude-code" },
      entity: { type: "task", external_id: "TASK-3" },
      payload: { task_external_id: "TASK-3", summary: "Claude Code PostToolUse: Edit" },
    });
    const wire = JSON.stringify(body);
    for (const leak of ["secret", "password", "s-1", "/home/dev"]) expect(wire).not.toContain(leak);
  });

  it("names a finished turn", async () => {
    const h = harness([202], ENV, JSON.stringify({ hook_event_name: "Stop", session_id: "s-2" }));
    await run(["hook"], h.io);
    expect(h.sent[0]?.body.payload).toEqual({ summary: "Claude Code finished a turn" });
  });

  it("refuses stdin that is not JSON", async () => {
    const h = harness([], ENV, "not json");
    expect(await run(["hook"], h.io)).toBe(EXIT_USAGE);
    expect(h.sent).toEqual([]);
  });
});

describe("usage", () => {
  it("names missing environment and options, and refuses an unknown status", async () => {
    let h = harness([], {});
    expect(await run(["publish-progress", "--summary", "x"], h.io)).toBe(EXIT_USAGE);
    expect(h.err[0]).toMatch(/missing environment: PIP_URL, PIP_TOKEN, PIP_ORGANIZATION_ID, PIP_PROJECT_ID/);
    h = harness([]);
    expect(await run(["publish-progress"], h.io)).toBe(EXIT_USAGE);
    expect(h.err[0]).toMatch(/--summary is required/);
    h = harness([]);
    expect(await run(["update-task", "--task", "T", "--status", "shipped"], h.io)).toBe(EXIT_USAGE);
    expect(h.err[0]).toMatch(/--status must be one of/);
    h = harness([]);
    expect(await run(["frobnicate"], h.io)).toBe(EXIT_USAGE);
    h = harness([]);
    expect(await run(["--help"], h.io)).toBe(0);
    expect(h.out[0]).toMatch(/^Usage: pip-sync/);
    expect(h.sent).toEqual([]);
  });
});

describe("docs/integrations/claude-code.md", () => {
  const doc = readFileSync("docs/integrations/claude-code.md", "utf8");
  const blocks = [...doc.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1] as string));

  it("documents an env snippet with exactly the variables pip-sync reads", () => {
    const env = blocks.find((b) => b.env)?.env as Record<string, string>;
    expect(Object.keys(env).sort()).toEqual([
      "PIP_ORGANIZATION_ID",
      "PIP_PROJECT_ID",
      "PIP_REPOSITORY_ID",
      "PIP_TASK",
      "PIP_TOKEN",
      "PIP_URL",
    ]);
  });

  it("documents hooks that run `pip-sync hook`, which accepts each hook's event", async () => {
    const hooks = blocks.find((b) => b.hooks)?.hooks as Record<
      string,
      { matcher?: string; hooks: { type: string; command: string }[] }[]
    >;
    expect(Object.keys(hooks).sort()).toEqual(["PostToolUse", "Stop"]);
    for (const [name, entries] of Object.entries(hooks)) {
      for (const hook of entries.flatMap((e) => e.hooks)) {
        expect(hook).toMatchObject({ type: "command", command: "pip-sync hook" });
        const h = harness([202], ENV, JSON.stringify({ hook_event_name: name, tool_name: "Edit" }));
        expect(await run(hook.command.split(" ").slice(1), h.io)).toBe(0);
        expect(h.sent).toHaveLength(1);
      }
    }
  });
});
