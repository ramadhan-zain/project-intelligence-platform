// The GitHub reader's token path (T-040): the mock checks no authentication (T-045 note), so this test checks that
// the reader buys an installation token with a valid App JWT and sends it on every REST request, renewing it only
// near expiry, and that it reads the endpoints a sync needs.
import { createVerify, generateKeyPairSync } from "node:crypto";
import { appJwt, githubReaderFactory } from "@pip/worker/providers/github";
import { describe, expect, it } from "vitest";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

function verifyJwt(jwt: string): Record<string, unknown> {
  const [header, payload, signature] = jwt.split(".") as [string, string, string];
  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${header}.${payload}`);
  expect(verifier.verify(publicKey, Buffer.from(signature, "base64url"))).toBe(true);
  expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
  return JSON.parse(Buffer.from(payload, "base64url").toString());
}

/** Not a credential: the value the stubbed GitHub hands out. */
const FAKE_INSTALLATION_TOKEN = `ghs_${"fake".repeat(3)}`;

describe("GitHub App JWT", () => {
  it("is RS256, issued a minute back, valid ten minutes, for the App id", () => {
    const now = Date.parse("2026-12-25T12:00:00Z");
    const claims = verifyJwt(appJwt({ appId: "123", privateKey: pem.replace(/\n/g, "\\n") }, now));
    expect(claims).toEqual({ iss: "123", iat: now / 1000 - 60, exp: now / 1000 + 540 });
  });
});

describe("GitHub reader", () => {
  it("authenticates every request with the installation token of the integration", async () => {
    const calls: { method: string; url: string; auth: string | null }[] = [];
    const fake: typeof fetch = async (input, init) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get("authorization");
      calls.push({ method: init?.method ?? "GET", url, auth });
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (url.endsWith("/app/installations/900001/access_tokens")) {
        return json(
          { token: FAKE_INSTALLATION_TOKEN, expires_at: new Date(Date.now() + 3_600_000).toISOString() },
          201,
        );
      }
      if (url.endsWith("/repos/pip-sample/repo-a")) {
        return json({ id: 700001, full_name: "pip-sample/repo-a", default_branch: "main" });
      }
      if (url.endsWith("/branches/main")) {
        return json({
          commit: { sha: "a".repeat(40), commit: { committer: { date: "2026-12-01T10:00:00Z" } } },
        });
      }
      if (url.includes("/contents/docs/a%20b.md?ref=")) {
        return json({ type: "file", encoding: "base64", content: Buffer.from("# Hello").toString("base64") });
      }
      if (url.includes("/compare/")) return json({ message: "Not Found" }, 404);
      return json({ message: "Not Found" }, 404);
    };
    const factory = githubReaderFactory({
      apiUrl: "https://api.example.test",
      credentials: { appId: "123", privateKey: pem },
      fetch: fake,
    });
    const reader = await factory({
      provider: "github",
      externalId: "pip-sample/repo-a",
      url: "https://github.com/pip-sample/repo-a",
      integrationId: "i-1",
      configuration: { github: { installation_id: 900001 } },
    });

    expect(await reader.describe?.()).toEqual({
      id: "700001",
      full_name: "pip-sample/repo-a",
      default_branch: "main",
    });
    expect(await reader.headCommit("main")).toEqual({
      sha: "a".repeat(40),
      committed_at: "2026-12-01T10:00:00.000Z",
    });
    expect(await reader.readFile("a".repeat(40), "docs/a b.md")).toBe("# Hello");
    // An unknown base: the caller reads the whole tree.
    expect(await reader.compare?.("b".repeat(40), "a".repeat(40))).toBeNull();

    const [tokenCall, ...rest] = calls;
    expect(tokenCall?.method).toBe("POST");
    expect(verifyJwt((tokenCall?.auth ?? "").replace(/^Bearer /, ""))).toMatchObject({ iss: "123" });
    // One token bought, reused on every REST call.
    expect(calls.filter((c) => c.url.includes("access_tokens"))).toHaveLength(1);
    expect(rest.map((c) => c.auth)).toEqual(rest.map(() => `Bearer ${FAKE_INSTALLATION_TOKEN}`));
  });

  it("refuses an integration without an installation when App credentials are set", () => {
    const factory = githubReaderFactory({
      apiUrl: "https://api.example.test",
      credentials: { appId: "1", privateKey: pem },
    });
    expect(() =>
      factory({
        provider: "github",
        externalId: "o/r",
        url: "https://github.com/o/r",
        integrationId: "i",
        configuration: {},
      }),
    ).toThrow(/no GitHub installation/);
    expect(() =>
      factory({ provider: "gitlab", externalId: "o/r", url: "https://gitlab.com/o/r", integrationId: "i" }),
    ).toThrow(/no repository reader/);
  });
});
