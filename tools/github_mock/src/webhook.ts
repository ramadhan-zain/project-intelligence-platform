// Signs and posts the webhook fixtures of fixtures/ (T-003, T-045, D-010). Each file is the raw request body, so
// the HMAC over the file is the X-Hub-Signature-256 GitHub would send with the same secret.
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");

export interface ManifestEntry {
  event: string;
  action: string | null;
  delivery: string;
  repository: string | null;
}

/** The fixtures in manifest order, which tells the story of github-integration.md §Fixtures. */
export function loadManifest(dir = FIXTURES_DIR): Record<string, ManifestEntry> {
  return JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")).fixtures;
}

/** `sha256=<hex>` over `body`, as GitHub signs a delivery. */
export function sign(body: string | Buffer, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export interface SendOptions {
  url: string;
  secret: string;
  /** Default: the fixture's manifest entry, else the fixture name. */
  event?: string;
  /** Default: a fresh id, so a resend is not deduplicated; pass the manifest's to assert dedup. */
  delivery?: string;
}

export interface SendResult {
  fixture: string;
  status: number;
  body: string;
}

/** Posts one fixture, signed, with GitHub's delivery headers. */
export async function sendFixture(fixture: string, options: SendOptions): Promise<SendResult> {
  const manifest = loadManifest();
  const body = readFileSync(join(FIXTURES_DIR, `${fixture}.json`));
  const res = await fetch(options.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "GitHub-Hookshot/pip-mock",
      "x-github-event": options.event ?? manifest[fixture]?.event ?? fixture,
      "x-github-delivery": options.delivery ?? randomUUID(),
      "x-hub-signature-256": sign(body, options.secret),
    },
    body,
  });
  return { fixture, status: res.status, body: await res.text() };
}

/** Posts every fixture but `ping`, in manifest order. */
export async function replayAll(options: Omit<SendOptions, "event">): Promise<SendResult[]> {
  const results: SendResult[] = [];
  for (const fixture of Object.keys(loadManifest())) {
    if (fixture === "ping") continue;
    results.push(await sendFixture(fixture, options));
  }
  return results;
}
