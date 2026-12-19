// Guard: `tools/bump-version.mjs` sets the one release version in every workspace manifest, and `--check`
// catches a manifest left behind (D-003, T-115). Bumps run against a temporary copy, never the checkout.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = "tools/bump-version.mjs";

/** Root manifest and every workspace package's (apps/*, packages/*, tools/*). */
const manifests = [
  "package.json",
  ...["apps", "packages", "tools"].flatMap((dir) =>
    readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => `${dir}/${e.name}/package.json`)
      .filter((m) => existsSync(m)),
  ),
];

/** Temporary copies made by this file; only these are ever removed. */
const copies: string[] = [];
afterAll(() => {
  for (const dir of copies) rmSync(dir, { recursive: true, force: true });
});

function copyManifests(): string {
  const dir = mkdtempSync(join(tmpdir(), "pip-bump-"));
  copies.push(dir);
  for (const m of manifests) cpSync(m, join(dir, m));
  return dir;
}

const run = (root: string, ...args: string[]) =>
  execFileSync(process.execPath, [SCRIPT, "--root", root, ...args], { encoding: "utf8", stdio: "pipe" });
const versionOf = (root: string, m: string) =>
  (JSON.parse(readFileSync(join(root, m), "utf8")) as { version: string }).version;

describe("bump-version", () => {
  it("finds the checkout's manifests in agreement", () => {
    expect(run(".", "--check")).toMatch(/^every manifest is at \d+\.\d+\.\d+/);
  });

  it("sets the version in every workspace manifest and keeps the rest of the file", () => {
    const root = copyManifests();
    const before = readFileSync(join(root, "apps/api/package.json"), "utf8");
    run(root, "9.8.7");
    for (const m of manifests) expect(versionOf(root, m), m).toBe("9.8.7");
    expect(readFileSync(join(root, "apps/api/package.json"), "utf8")).toBe(
      before.replace(/"version": "[^"]*"/, '"version": "9.8.7"'),
    );
    expect(run(root, "--check", "v9.8.7")).toContain("every manifest is at 9.8.7");
  });

  it("--check fails when a manifest is left behind or the tag differs", () => {
    const root = copyManifests();
    run(root, "1.2.3");
    expect(() => run(root, "--check", "1.2.4")).toThrow(/expected 1.2.4/);
    const lagging = join(root, "packages/db/package.json");
    writeFileSync(lagging, readFileSync(lagging, "utf8").replace('"1.2.3"', '"1.2.2"'));
    expect(() => run(root, "--check")).toThrow(/manifests disagree/);
  });

  it("refuses something that is not X.Y.Z", () => {
    const root = copyManifests();
    expect(() => run(root, "1.2")).toThrow(/not a version/);
    expect(() => run(root)).toThrow(/usage/);
  });
});
