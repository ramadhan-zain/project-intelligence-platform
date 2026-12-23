#!/usr/bin/env node
// One version for the whole repository (D-003, T-115).
//   node tools/bump-version.mjs X.Y.Z          set `version` in every manifest
//   node tools/bump-version.mjs --check [X.Y.Z] every manifest carries the same version (and it is X.Y.Z)
// `--root <dir>` runs against another checkout (tests). Only the `"version"` line changes; formatting is kept.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

/** Every manifest that carries the release version; keep in step with CLAUDE.md → Versioning. */
const MANIFESTS = [
  "package.json",
  "apps/web/package.json",
  "apps/api/package.json",
  "apps/worker/package.json",
  "apps/mcp/package.json",
  "packages/contracts/package.json",
  "packages/domain/package.json",
  "packages/db/package.json",
  "packages/cli/package.json",
  "tools/github_mock/package.json",
];

const SEMVER = /^\d+\.\d+\.\d+$/;
const VERSION_LINE = /^(\s*"version":\s*")([^"]*)(")/m;

function fail(message) {
  console.error(message);
  process.exit(1);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { check: { type: "boolean", default: false }, root: { type: "string", default: "." } },
});
const target = positionals[0]?.replace(/^v/, "");
if (target !== undefined && !SEMVER.test(target)) fail(`not a version X.Y.Z: ${positionals[0]}`);
if (!values.check && target === undefined) fail("usage: bump-version.mjs X.Y.Z | --check [X.Y.Z]");

const versions = new Map();
for (const manifest of MANIFESTS) {
  const path = join(values.root, manifest);
  const text = readFileSync(path, "utf8");
  const match = VERSION_LINE.exec(text);
  if (!match) fail(`${manifest}: no "version" field`);
  versions.set(manifest, match[2]);
  if (!values.check && match[2] !== target) {
    writeFileSync(path, text.replace(VERSION_LINE, `$1${target}$3`));
    console.log(`${manifest}: ${match[2]} → ${target}`);
  }
}

if (values.check) {
  const found = new Set(versions.values());
  if (found.size !== 1) {
    fail(`manifests disagree:\n${[...versions].map(([m, v]) => `  ${m}: ${v}`).join("\n")}`);
  }
  const [version] = found;
  if (target !== undefined && version !== target) fail(`manifests are at ${version}, expected ${target}`);
  console.log(`every manifest is at ${version}`);
} else {
  console.log(`version ${target}; add the CHANGELOG entry in the same PR (docs/RELEASE.md)`);
}
