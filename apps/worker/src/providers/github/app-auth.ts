// GitHub App authentication (T-040, OQ-021, OQ-034): an App JWT (RS256, signed with `GITHUB_APP_PRIVATE_KEY`) buys
// an installation access token, which reads the installation's repositories for one hour. Tokens are kept until a
// minute before they expire; nothing else is cached.
import { createSign } from "node:crypto";

export interface GithubAppCredentials {
  appId: string;
  /** PEM, PKCS#1 or PKCS#8; `\n` escapes (as in an env file) are accepted. */
  privateKey: string;
}

const b64url = (data: string | Buffer) => Buffer.from(data).toString("base64url");

/** An App JWT valid for nine minutes, issued a minute in the past against clock drift (GitHub's advice). */
export function appJwt(credentials: GithubAppCredentials, now = Date.now()): string {
  const iat = Math.floor(now / 1000) - 60;
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iat, exp: iat + 600, iss: credentials.appId }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  const key = credentials.privateKey.replace(/\\n/g, "\n");
  return `${header}.${payload}.${b64url(signer.sign(key))}`;
}

export type FetchLike = typeof fetch;

/** Installation tokens per installation id, renewed a minute before they expire. */
export function installationTokens(
  apiUrl: string,
  credentials: GithubAppCredentials,
  fetchImpl: FetchLike = fetch,
): (installationId: number) => Promise<string> {
  const cache = new Map<number, { token: string; expiresAt: number }>();
  return async (installationId) => {
    const hit = cache.get(installationId);
    if (hit && hit.expiresAt - 60_000 > Date.now()) return hit.token;
    const res = await fetchImpl(`${apiUrl}/app/installations/${installationId}/access_tokens`, {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${appJwt(credentials)}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "pip-worker",
      },
    });
    if (!res.ok) throw new Error(`GitHub installation token for ${installationId}: HTTP ${res.status}`);
    const body = (await res.json()) as { token: string; expires_at: string };
    cache.set(installationId, { token: body.token, expiresAt: Date.parse(body.expires_at) });
    return body.token;
  };
}
