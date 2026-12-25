// The GitHub mock (T-045, OQ-126, D-010): it serves the sample repositories through the REST endpoints a pull sync
// reads, with the same head commit and blob ids as the worker's folder reader, and posts every webhook fixture
// signed as GitHub signs it. Local ports only; nothing reaches github.com.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { folderReader } from "@pip/worker/sync";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createGithubMock,
  type GithubMock,
  sampleRepositories,
} from "../../../tools/github_mock/src/server.js";
import { loadManifest, replayAll, sendFixture } from "../../../tools/github_mock/src/webhook.js";

const reposDir = fileURLToPath(new URL("../../fixtures/repos/", import.meta.url));
const repoA = fileURLToPath(new URL("../../fixtures/repos/repo-a/", import.meta.url));
const mock: GithubMock = createGithubMock(sampleRepositories(reposDir));
let api: string;

interface TreeEntry {
  path: string;
  type: "blob" | "tree";
  sha: string;
}

// biome-ignore lint/suspicious/noExplicitAny: GitHub REST JSON
const get = async (path: string): Promise<{ status: number; body: any }> => {
  const res = await fetch(`${api}${path}`);
  return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
  api = await mock.listen(0);
});
afterAll(() => mock.close());

describe("GitHub REST mock", () => {
  it("serves the repository with its id and default branch", async () => {
    const { status, body } = await get("/repos/pip-sample/repo-a");
    expect(status).toBe(200);
    expect(body).toMatchObject({ id: 700001, full_name: "pip-sample/repo-a", default_branch: "main" });
    expect((await get("/repos/pip-sample/repo-z")).status).toBe(404);
  });

  it("reports the folder reader's head commit and blob ids", async () => {
    const reader = folderReader(repoA);
    const head = await reader.headCommit("main");
    const branch = await get("/repos/pip-sample/repo-a/branches/main");
    expect(branch.status).toBe(200);
    expect(branch.body.commit.sha).toBe(head.sha);
    expect((await get("/repos/pip-sample/repo-a/branches/nope")).status).toBe(404);

    const tree = await get(`/repos/pip-sample/repo-a/git/trees/${head.sha}?recursive=1`);
    expect(tree.status).toBe(200);
    const entries: TreeEntry[] = tree.body.tree;
    const blobs = entries.filter((e) => e.type === "blob").map((e) => ({ path: e.path, blob_sha: e.sha }));
    expect(blobs).toEqual(await reader.listFiles(head.sha));
    expect(entries.some((e) => e.type === "tree")).toBe(true);
  });

  it("serves file contents from tests/fixtures/repos at the head", async () => {
    const reader = folderReader(repoA);
    const head = await reader.headCommit("main");
    const [first] = await reader.listFiles(head.sha);
    if (!first) throw new Error("repo-a is empty");
    for (const ref of ["main", head.sha]) {
      const { status, body } = await get(`/repos/pip-sample/repo-a/contents/${first.path}?ref=${ref}`);
      expect(status).toBe(200);
      expect(body).toMatchObject({ type: "file", encoding: "base64", path: first.path, sha: first.blob_sha });
      expect(Buffer.from(body.content, "base64").toString("utf8")).toBe(
        await reader.readFile(head.sha, first.path),
      );
    }
    expect((await get(`/repos/pip-sample/repo-a/contents/${first.path}?ref=${"0".repeat(40)}`)).status).toBe(
      404,
    );
    expect((await get("/repos/pip-sample/repo-a/contents/missing.md")).status).toBe(404);
  });

  it("compares the head with itself and knows no other commit", async () => {
    const head = (await get("/repos/pip-sample/repo-b/branches/main")).body.commit.sha;
    const same = await get(`/repos/pip-sample/repo-b/compare/${head}...main`);
    expect(same.status).toBe(200);
    expect(same.body).toMatchObject({ status: "identical", ahead_by: 0, files: [] });
    expect((await get(`/repos/pip-sample/repo-b/compare/${"0".repeat(40)}...${head}`)).status).toBe(404);
  });

  it("lists no commit history and no open pull requests", async () => {
    expect(await get("/repos/pip-sample/repo-a/commits?sha=main&per_page=100")).toEqual({
      status: 200,
      body: [],
    });
    expect(await get("/repos/pip-sample/repo-a/pulls?state=open")).toEqual({ status: 200, body: [] });
  });
});

describe("webhook replay", () => {
  const secret = randomBytes(16).toString("hex");
  const received: { event: string; delivery: string; valid: boolean; body: string }[] = [];
  let receiver: Server;
  let url: string;

  beforeAll(async () => {
    receiver = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
        const given = Buffer.from(String(req.headers["x-hub-signature-256"] ?? ""));
        received.push({
          event: String(req.headers["x-github-event"]),
          delivery: String(req.headers["x-github-delivery"]),
          valid: given.length === expected.length && timingSafeEqual(given, expected),
          body: body.toString("utf8"),
        });
        res.writeHead(202).end();
      });
    });
    await new Promise<void>((done) => receiver.listen(0, "127.0.0.1", done));
    url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/api/webhooks/github`;
  });
  afterAll(() => new Promise<void>((done) => receiver.close(() => done())));

  it("posts each fixture with a valid signature and its manifest event, in manifest order", async () => {
    received.length = 0;
    const manifest = loadManifest();
    const results = await replayAll({ url, secret });
    const names = Object.keys(manifest).filter((n) => n !== "ping");
    expect(results.map((r) => [r.fixture, r.status])).toEqual(names.map((n) => [n, 202]));
    expect(received.map((r) => r.event)).toEqual(names.map((n) => manifest[n]?.event));
    expect(received.every((r) => r.valid)).toBe(true);
    expect(new Set(received.map((r) => r.delivery)).size).toBe(names.length);
  });

  it("sends the manifest's delivery id when asked, so a test can assert dedup", async () => {
    received.length = 0;
    const entry = loadManifest().push;
    if (!entry) throw new Error("push fixture missing");
    await sendFixture("push", { url, secret, delivery: entry.delivery });
    expect(received).toMatchObject([{ event: "push", delivery: entry.delivery, valid: true }]);
  });

  it("is refused by a receiver with another secret", async () => {
    received.length = 0;
    await sendFixture("ping", { url, secret: "other" });
    expect(received).toMatchObject([{ event: "ping", valid: false }]);
  });
});
