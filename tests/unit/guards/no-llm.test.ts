// Guard: ordinary Git and task synchronization makes no LLM calls (T-103, NFR-3, AC-18). The dependency rule
// `no-llm-on-sync` in .dependency-cruiser.cjs keeps LLM SDKs and first-party llm/ modules out of the sync path
// (the worker's processors, sync and adapters, packages/domain, packages/db); `pnpm lint` runs it in CI.
// Here the rule is run against a scratch tree with forbidden imports planted, and against the real sources.
// The runtime half (a full sync of the fixtures with LLM variables unset and outbound network refused) is
// tests/integration/worker/no-llm-sync.test.ts.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const RULE = "no-llm-on-sync";
const CONFIG = resolve(".dependency-cruiser.cjs");
const DEPCRUISE = resolve("node_modules/dependency-cruiser/bin/dependency-cruiser.mjs");

interface Violation {
  from: string;
  to: string;
  rule: { name: string };
}

const depcruise = (cwd: string, config: string, paths: string[], ...args: string[]) =>
  spawnSync(process.execPath, [DEPCRUISE, ...paths, "--config", config, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

/** The violations depcruise reports for `paths` under `cwd`. */
function violations(cwd: string, config: string, paths: string[]): Violation[] {
  const out = depcruise(cwd, config, paths, "--output-type", "json");
  return (JSON.parse(out.stdout) as { summary: { violations: Violation[] } }).summary.violations;
}

/** Scratch tree: path → source. Imports of packages that are not installed there do not resolve; the rule
 * matches the bare name, so it holds before an LLM package is ever added. */
const PLANTED: Record<string, string> = {
  "apps/worker/src/sync/probe.ts":
    'import Anthropic from "@anthropic-ai/sdk";\nexport const c = Anthropic;\n',
  "apps/worker/src/processors/probe.ts":
    'import { summarize } from "../llm/client.js";\nexport { summarize };\n',
  "apps/worker/src/llm/client.ts": "export const summarize = (text: string) => text;\n",
  // An adapters/ folder may hold provider SDKs (providers-behind-adapters), but not an LLM one.
  "apps/worker/src/adapters/notes/probe.ts": 'import OpenAI from "openai";\nexport const c = OpenAI;\n',
  "packages/domain/src/probe.ts": 'import { generateText } from "ai";\nexport { generateText };\n',
  "packages/db/src/probe.ts":
    'import { ChatAnthropic } from "@langchain/anthropic";\nexport { ChatAnthropic };\n',
  // Allowed: the LLM provider lives behind providers/, outside the sync path (T-090).
  "apps/worker/src/providers/llm/anthropic.ts":
    'import Anthropic from "@anthropic-ai/sdk";\nexport const c = Anthropic;\n',
  "apps/worker/src/jobs/summaries.ts": 'import { c } from "../providers/llm/anthropic.js";\nexport { c };\n',
};

let scratch: string;

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "pip-no-llm-"));
  cpSync(CONFIG, join(scratch, ".dependency-cruiser.cjs"));
  writeFileSync(join(scratch, "tsconfig.json"), JSON.stringify({ compilerOptions: { module: "nodenext" } }));
  for (const [path, source] of Object.entries(PLANTED)) {
    mkdirSync(dirname(join(scratch, path)), { recursive: true });
    writeFileSync(join(scratch, path), source);
  }
});

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe("no LLM on the sync path (NFR-3, AC-18)", () => {
  const scratchConfig = () => join(scratch, ".dependency-cruiser.cjs");

  it("fails the lint run (non-zero exit, as in CI) on a forbidden import", { timeout: 60_000 }, () => {
    const out = depcruise(scratch, scratchConfig(), ["apps/worker/src/sync"]);
    expect(out.status).not.toBe(0);
    expect(out.stdout).toContain(RULE);
  });

  it("flags every forbidden import into the sync path", { timeout: 60_000 }, () => {
    const offenders = violations(scratch, scratchConfig(), ["apps", "packages"])
      .filter((v) => v.rule.name === RULE)
      .map((v) => v.from)
      .sort();
    expect(offenders).toEqual([
      "apps/worker/src/adapters/notes/probe.ts",
      "apps/worker/src/processors/probe.ts",
      "apps/worker/src/sync/probe.ts",
      "packages/db/src/probe.ts",
      "packages/domain/src/probe.ts",
    ]);
  });

  it("leaves an LLM provider outside the sync path alone", { timeout: 60_000 }, () => {
    const found = violations(scratch, scratchConfig(), ["apps/worker/src/providers", "apps/worker/src/jobs"]);
    expect(found.filter((v) => v.rule.name === RULE)).toEqual([]);
  });

  it("finds no LLM import in the real sync path", { timeout: 60_000 }, () => {
    const found = violations(".", CONFIG, ["apps/worker/src", "packages/domain/src", "packages/db/src"]);
    expect(found.filter((v) => v.rule.name === RULE)).toEqual([]);
  });
});
