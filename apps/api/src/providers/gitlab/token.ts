// GitLab webhook authentication (T-095, NFR-9, OQ-173): GitLab sends the webhook's secret token as is in
// `X-Gitlab-Token`, it signs nothing; the token is compared in constant time.
import { createHash, timingSafeEqual } from "node:crypto";

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

export function verifyGitlabToken(header: string | undefined, secret: string): boolean {
  if (typeof header !== "string" || header.length === 0 || secret.length === 0) return false;
  return timingSafeEqual(digest(header), digest(secret));
}
