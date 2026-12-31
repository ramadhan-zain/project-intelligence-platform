// Linear and Jira webhook signatures (T-128, NFR-9; OQ-189): HMAC-SHA256 of the raw request body with the tracker's
// signing secret, compared in constant time and checked before the body is parsed. Linear sends the hex digest in
// `Linear-Signature`; Jira Cloud sends `X-Hub-Signature: sha256=<hex>` for a webhook registered with a secret.
import { createHmac, timingSafeEqual } from "node:crypto";

const LINEAR = /^([0-9a-f]{64})$/i;
const JIRA = /^sha256=([0-9a-f]{64})$/i;

function matches(body: Buffer, hex: string | undefined, secret: string): boolean {
  if (!hex) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  const presented = Buffer.from(hex, "hex");
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}

/** True when `header` (`Linear-Signature`) is Linear's signature of exactly `body` under `secret`. */
export function verifyLinearSignature(body: Buffer, header: string | undefined, secret: string): boolean {
  return matches(body, LINEAR.exec(header ?? "")?.[1], secret);
}

/** True when `header` (`X-Hub-Signature`) is Jira's signature of exactly `body` under `secret`. */
export function verifyJiraSignature(body: Buffer, header: string | undefined, secret: string): boolean {
  return matches(body, JIRA.exec(header ?? "")?.[1], secret);
}
