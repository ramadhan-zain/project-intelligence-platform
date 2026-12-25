// `X-Hub-Signature-256` (NFR-9, OQ-021): HMAC-SHA256 of the raw request body with the App's webhook secret,
// compared in constant time. Checked before the body is parsed.
import { createHmac, timingSafeEqual } from "node:crypto";

const SIGNATURE = /^sha256=([0-9a-f]{64})$/i;

/** True when `header` is GitHub's signature of exactly `body` under `secret`. */
export function verifyGithubSignature(body: Buffer, header: string | undefined, secret: string): boolean {
  const match = SIGNATURE.exec(header ?? "");
  if (!match?.[1]) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  const presented = Buffer.from(match[1], "hex");
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}
