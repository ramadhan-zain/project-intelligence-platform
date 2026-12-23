// GitHub webhook fixtures (T-003, OQ-136): one per consumed event and action, each listed in the manifest, carrying
// the fields the mapping table of docs/fsd/github-integration.md reads, with placeholder data only.
import { readdirSync, readFileSync } from "node:fs";
import { compilePatterns, extractTaskLinks } from "@pip/domain";
import { describe, expect, it } from "vitest";

const dir = new URL("../../tools/github_mock/fixtures/", import.meta.url);
// GitHub payloads are deep and owned by GitHub; the tests below assert the fields they read.
// biome-ignore lint/suspicious/noExplicitAny: untyped fixture JSON
type Json = Record<string, any>;
const read = (file: string): Json => JSON.parse(readFileSync(new URL(file, dir), "utf8"));

interface Entry {
  event: string;
  action: string | null;
  delivery: string;
  repository: string | null;
  source: string;
  adjusted: string;
}
const manifest = read("manifest.json").fixtures as Record<string, Entry>;
const files = readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "manifest.json");
const fixture = (name: string) => read(`${name}.json`);

const SAMPLE_REPOS = { "pip-sample/repo-a": 700001, "pip-sample/repo-b": 700002 } as const;
const SHA = /^[0-9a-f]{40}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** Every event and action github-integration.md consumes, by fixture name. */
const CONSUMED = {
  "installation_repositories.added": ["installation_repositories", "added"],
  "create.branch": ["create", null],
  push: ["push", null],
  "pull_request.opened": ["pull_request", "opened"],
  "pull_request.synchronize": ["pull_request", "synchronize"],
  "pull_request_review.approved": ["pull_request_review", "submitted"],
  "pull_request_review.changes_requested": ["pull_request_review", "submitted"],
  "pull_request.closed.merged": ["pull_request", "closed"],
  "pull_request.closed.unmerged": ["pull_request", "closed"],
  "release.published": ["release", "published"],
} as const;

describe("GitHub fixture manifest", () => {
  it("lists every fixture file, and every entry has its file", () => {
    expect(files.map((f) => f.slice(0, -".json".length)).sort()).toEqual(Object.keys(manifest).sort());
  });

  it("covers every consumed event and action", () => {
    for (const [name, [event, action]] of Object.entries(CONSUMED)) {
      expect(manifest[name], name).toMatchObject({ event, action });
    }
  });

  it.each(Object.entries(manifest))("%s names its source, headers and a matching action", (name, entry) => {
    expect(entry.delivery).toMatch(/^[0-9a-f-]{36}$/);
    expect(
      entry.source === "hand-written" || entry.source.startsWith("https://github.com/octokit/webhooks/"),
    ).toBe(true);
    expect(entry.adjusted.length).toBeGreaterThan(0);
    const payload = fixture(name);
    expect(payload.action ?? null).toBe(entry.action);
    if (entry.repository) {
      expect(payload.repository.full_name).toBe(entry.repository);
      expect(payload.repository.id).toBe(SAMPLE_REPOS[entry.repository as keyof typeof SAMPLE_REPOS]);
    }
  });

  it("deliveries are unique", () => {
    const ids = Object.values(manifest).map((e) => e.delivery);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("GitHub fixtures: placeholder data only", () => {
  it.each(files)("%s has no real emails, tokens or keys", (file) => {
    const text = readFileSync(new URL(file, dir), "utf8");
    const emails = text.match(/[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? [];
    expect(emails.filter((e) => !e.endsWith("@example.com") && e !== "git@github.com")).toEqual([]);
    expect(text).not.toMatch(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w+)|-----BEGIN [A-Z ]*PRIVATE KEY/);
    expect(text).not.toMatch(/codertocat|octocat|hello-world/i);
  });

  it("App deliveries carry the sample installation", () => {
    for (const name of Object.keys(CONSUMED)) {
      expect(fixture(name).installation?.id, name).toBe(900001);
    }
  });
});

describe("GitHub fixtures: fields the mapping reads (github-integration.md §Mapping)", () => {
  it("installation_repositories.added → git.repository_connected", () => {
    const p = fixture("installation_repositories.added");
    expect(p.installation.permissions).toEqual({
      contents: "read",
      metadata: "read",
      pull_requests: "read",
      issues: "read",
    });
    expect(p.repositories_added.map((r: Json) => [r.id, r.full_name])).toEqual(
      Object.entries(SAMPLE_REPOS).map(([n, id]) => [id, n]),
    );
    // The webhook carries no default branch; T-040 reads it from the REST API.
    expect(p.repositories_added[0].default_branch).toBeUndefined();
  });

  it("create (branch) → git.branch_created", () => {
    const p = fixture("create.branch");
    expect(p).toMatchObject({ ref_type: "branch", master_branch: "main" });
    expect(p.ref).toEqual(expect.any(String));
  });

  it("push → git.push and git.commit_created per commit", () => {
    const p = fixture("push");
    expect(p.ref).toMatch(/^refs\/heads\//);
    expect([p.before, p.after]).toEqual([expect.stringMatching(SHA), expect.stringMatching(SHA)]);
    expect(typeof p.forced).toBe("boolean");
    expect(p.commits.length).toBeGreaterThan(0);
    expect(p.after).toBe(p.commits.at(-1).id);
    for (const c of p.commits) {
      expect(c.id).toMatch(SHA);
      expect(c.timestamp).toMatch(ISO);
      expect(c.author).toEqual({
        name: expect.any(String),
        email: expect.any(String),
        username: expect.any(String),
      });
      expect([...c.added, ...c.removed, ...c.modified].length).toBeGreaterThan(0);
      expect(c.url).toMatch(/^https:\/\/github\.com\//);
    }
  });

  it.each([
    "pull_request.opened",
    "pull_request.synchronize",
    "pull_request.closed.merged",
    "pull_request.closed.unmerged",
  ])("%s → git.pull_request", (name) => {
    const { pull_request: pr, number } = fixture(name);
    expect(pr.number).toBe(number);
    expect(pr).toMatchObject({ title: expect.any(String), base: { ref: "main" } });
    expect(pr.head.ref).toEqual(expect.any(String));
    expect(pr.head.sha).toMatch(SHA);
    expect(pr.user.login).toEqual(expect.any(String));
    expect(pr.html_url).toMatch(/^https:\/\/github\.com\/.+\/pull\/\d+$/);
  });

  it("closed merged carries merged_at and merge_commit_sha; closed unmerged has merged false", () => {
    const merged = fixture("pull_request.closed.merged").pull_request;
    const unmerged = fixture("pull_request.closed.unmerged").pull_request;
    expect(merged).toMatchObject({ state: "closed", merged: true, merged_at: expect.stringMatching(ISO) });
    expect(merged.merge_commit_sha).toMatch(SHA);
    expect(unmerged).toMatchObject({ state: "closed", merged: false, merged_at: null });
  });

  it("synchronize moves the head from before to after", () => {
    const p = fixture("pull_request.synchronize");
    expect(p.before).not.toBe(p.after);
    expect(p.pull_request.head.sha).toBe(p.after);
  });

  it.each([
    ["pull_request_review.approved", "approved"],
    ["pull_request_review.changes_requested", "changes_requested"],
  ])("%s → git.pull_request (%s)", (name, state) => {
    const p = fixture(name);
    expect(p.review).toMatchObject({
      state,
      commit_id: p.pull_request.head.sha,
      submitted_at: expect.stringMatching(ISO),
    });
    // A second account reviews: GitHub refuses a review of one's own pull request.
    expect(p.review.user.login).not.toBe(p.pull_request.user.login);
  });

  it("release.published → git.release", () => {
    const { release } = fixture("release.published");
    expect(release).toMatchObject({ tag_name: "v1.0.0", target_commitish: "main", draft: false });
    expect(release.published_at).toMatch(ISO);
    expect(release.html_url).toMatch(/^https:\/\/github\.com\//);
  });
});

describe("GitHub fixtures: task ids for association (T-043)", () => {
  const patterns = compilePatterns([
    { integrationId: "repo-a", pattern: "TASK-\\d+" },
    { integrationId: "repo-b", pattern: "WEB-\\d+" },
  ]);
  const ids = (texts: Parameters<typeof extractTaskLinks>[0]) =>
    extractTaskLinks(texts, patterns).map((l) => `${l.integrationId}:${l.taskExternalId}`);

  it("branch names carry task ids", () => {
    expect(ids([{ source: "branch", text: fixture("create.branch").ref }])).toEqual(["repo-a:TASK-3"]);
    const head = fixture("pull_request.closed.unmerged").pull_request.head.ref;
    expect(ids([{ source: "branch", text: head }])).toEqual(["repo-b:WEB-13"]);
  });

  it("commit messages carry task ids", () => {
    const messages = fixture("push").commits.map((c: Json) => ({
      source: "message" as const,
      text: c.message,
    }));
    expect(ids(messages)).toEqual(["repo-a:TASK-3"]);
  });

  it("pull request title and description carry task ids", () => {
    const { title, body } = fixture("pull_request.opened").pull_request;
    expect(ids([{ source: "description", text: `${title}\n${body}` }])).toEqual(["repo-a:TASK-3"]);
  });
});
