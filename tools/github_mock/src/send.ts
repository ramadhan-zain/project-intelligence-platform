// Posts a GitHub webhook fixture to the API with a valid X-Hub-Signature-256 (T-003, T-045).
// Usage: node --import tsx tools/github_mock/src/send.ts <fixture-name|--all> [event-name]
// The event defaults to the fixture's entry in fixtures/manifest.json (OQ-136). The delivery id is fresh on every
// send so a resend is not deduplicated; the manifest's fixed `delivery` is for tests that assert dedup.
// `--all` replays every fixture but `ping` in manifest order.
import { replayAll, type SendResult, sendFixture } from "./webhook.js";

const [fixture = "ping", event] = process.argv.slice(2);
const secret = process.env.GITHUB_WEBHOOK_SECRET;
if (!secret) throw new Error("GITHUB_WEBHOOK_SECRET is not set");
const url = process.env.WEBHOOK_URL ?? "http://localhost:8088/api/webhooks/github";

const results: SendResult[] =
  fixture === "--all"
    ? await replayAll({ url, secret })
    : [await sendFixture(fixture, { url, secret, event })];
for (const r of results) console.log(`${r.fixture}: ${r.status} ${r.body}`);
if (results.some((r) => r.status >= 400)) process.exitCode = 1;
