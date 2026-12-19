// Fails the web build when the browser bundle (`.next/static`) carries a database URL, a server secret's name, or
// the value of any server secret set in the build environment (T-070). The web app talks to the API only.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const SERVER_SECRETS = [
  "DATABASE_URL",
  "DATABASE_MIGRATION_URL",
  "APP_DB_PASSWORD",
  "POSTGRES_PASSWORD",
  "SESSION_SECRET",
  "SECRETS_ENCRYPTION_KEY",
  "SECRETS_ENCRYPTION_PREVIOUS_KEYS",
  "SMTP_URL",
  "GITHUB_CLIENT_SECRET",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_WEBHOOK_SECRET",
];
const PATTERNS = [
  /postgres(?:ql)?:\/\//,
  /redis:\/\//,
  ...SERVER_SECRETS.map((name) => new RegExp(`\\b${name}\\b`)),
];
const values = SERVER_SECRETS.map((name) => process.env[name]).filter(
  (v) => typeof v === "string" && v.length >= 8,
);

const root = new URL("../.next/static", import.meta.url).pathname;
function* files(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.(js|css|html|json|map)$/.test(entry)) yield path;
  }
}

const problems = [];
let checked = 0;
for (const file of files(root)) {
  checked += 1;
  const text = readFileSync(file, "utf8");
  for (const pattern of PATTERNS) if (pattern.test(text)) problems.push(`${file}: matches ${pattern}`);
  for (const value of values)
    if (text.includes(value)) problems.push(`${file}: contains a server secret's value`);
}
if (checked === 0) {
  console.error("check-bundle: no files under .next/static; run next build first");
  process.exit(1);
}
if (problems.length > 0) {
  console.error(`check-bundle: server secrets in the browser bundle:\n${problems.join("\n")}`);
  process.exit(1);
}
console.log(`check-bundle: ${checked} browser files, no database URL or server secret`);
