// Guard: the coverage gate (T-100, NFR-15, OQ-032). Line, function, branch and statement coverage over
// packages/contracts and packages/domain stay at 80 % or more, enforced by `pnpm test` in CI's `check` job.
// Lowering a threshold needs a decision: a D-row in docs/fsd/decisions.md naming coverage and the new value.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import config from "../../../vitest.config.js";

const FLOOR = 80;
const METRICS = ["lines", "functions", "branches", "statements"] as const;
const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

describe("coverage gate (NFR-15)", () => {
  const coverage = config.test?.coverage as {
    include?: string[];
    thresholds?: Partial<Record<(typeof METRICS)[number], number>>;
  };

  it("measures packages/contracts and packages/domain", () => {
    expect(coverage.include).toEqual(
      expect.arrayContaining(["packages/contracts/src/**/*.ts", "packages/domain/src/**/*.ts"]),
    );
  });

  it("keeps every threshold at 80 % unless a decision lowered it", () => {
    const decisions = read("docs/fsd/decisions.md");
    for (const metric of METRICS) {
      const value = coverage.thresholds?.[metric];
      expect(value, `${metric} threshold`).toBeTypeOf("number");
      if ((value as number) >= FLOOR) continue;
      const decided = new RegExp(`^\\| D-\\d+ \\|[^\\n]*coverage[^\\n]*\\b${value}\\s*%`, "im");
      expect(decisions, `${metric} at ${value} % needs a D-row in decisions.md`).toMatch(decided);
    }
  });

  it("runs with coverage in CI's check job", () => {
    const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;
    expect(scripts.test).toMatch(/vitest run --coverage/);
    const ci = parse(read(".github/workflows/ci.yml")) as {
      jobs: { check: { steps: { run?: string }[] } };
    };
    expect(ci.jobs.check.steps.map((s) => s.run)).toContain("pnpm test");
  });
});
