// The GitHub REST endpoints a pull sync reads (T-045, OQ-126), served from local folders: each repository is
// the tree of one commit on its default branch, like the worker's folder reader. Blob ids are Git's, so they
// match what GitHub reports for the same file; the commit id is a SHA-1 over the sorted paths and blob ids, the
// folder reader's, so a reader over the mock and one over the folder see the same head. Earlier commits are other
// folders (`history`, T-053): trees, contents and compare know them too. Commits and open pull requests are empty.
// Files are read on each request, so an edit shows at once. No authentication is checked; for dev and CI only.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join, relative, sep } from "node:path";

export interface MockRepository {
  /** The folder served as the tree of the head commit. */
  folder: string;
  /** GitHub's numeric repository id; the fixtures use 700001 and 700002. */
  id: number;
  /** Default: `main`. */
  defaultBranch?: string;
  /** ISO 8601 time of the head commit; default: the mock's start. */
  committedAt?: string;
  /** Folders of earlier commits of the default branch, oldest first (T-053): compare reads between any two. */
  history?: string[];
}

interface Snapshot {
  sha: string;
  files: { path: string; sha: string; content: Buffer }[];
}

/** Git's blob id of `content`. */
export function gitBlobSha(content: Buffer): string {
  return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

async function snapshot(folder: string): Promise<Snapshot> {
  const files: Snapshot["files"] = [];
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    const content = await readFile(full);
    files.push({ path: relative(folder, full).split(sep).join("/"), sha: gitBlobSha(content), content });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  const tree = createHash("sha1");
  for (const f of files) tree.update(`${f.path}\0${f.sha}\n`);
  return { sha: tree.digest("hex"), files };
}

const sha1 = (text: string) => createHash("sha1").update(text).digest("hex");

/** Directory entries of a recursive tree, as GitHub lists them beside the blobs. */
function directories(paths: string[]): string[] {
  const dirs = new Set<string>();
  for (const p of paths) {
    const parts = p.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  return [...dirs];
}

export interface GithubMock {
  server: Server;
  /** Listens on `port` (0: any free port) and resolves the base URL, e.g. `http://127.0.0.1:8090`. */
  listen(port?: number, host?: string): Promise<string>;
  close(): Promise<void>;
}

/** A mock of api.github.com for `repos`, keyed by `owner/name`. */
export function createGithubMock(repos: Record<string, MockRepository>): GithubMock {
  const startedAt = new Date().toISOString();
  let base = "";

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };
  const notFound = (res: ServerResponse) =>
    send(res, 404, {
      message: "Not Found",
      documentation_url: "https://docs.github.com/rest",
      status: "404",
    });

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://mock");
    const match = /^\/repos\/([^/]+)\/([^/]+)(?:\/(.*))?$/.exec(url.pathname);
    if (req.method !== "GET" || !match) return notFound(res);
    const [, owner = "", name = "", rest = ""] = match.map((m) =>
      m === undefined ? m : decodeURIComponent(m),
    );
    const fullName = `${owner}/${name}`;
    const repo = repos[fullName];
    if (!repo) return notFound(res);
    const branch = repo.defaultBranch ?? "main";
    const head = await snapshot(repo.folder);
    const earlier = await Promise.all((repo.history ?? []).map((folder) => snapshot(folder)));
    const committedAt = repo.committedAt ?? startedAt;
    const api = `${base}/repos/${fullName}`;
    /** A branch name or commit id that names the head or an earlier commit; undefined otherwise. */
    const resolve = (ref: string | null) =>
      ref === null || ref === branch || ref === head.sha ? head : earlier.find((e) => e.sha === ref);
    const commit = {
      sha: head.sha,
      url: `${api}/commits/${head.sha}`,
      html_url: `https://github.com/${fullName}/commit/${head.sha}`,
      commit: {
        message: "Sample repository snapshot",
        author: { name: "sample-dev", email: "sample-dev@example.com", date: committedAt },
        committer: { name: "sample-dev", email: "sample-dev@example.com", date: committedAt },
        tree: { sha: sha1(`tree ${head.sha}`) },
      },
      parents: [],
    };

    if (rest === "") {
      return send(res, 200, {
        id: repo.id,
        name,
        full_name: fullName,
        owner: { login: owner, type: "Organization" },
        private: false,
        default_branch: branch,
        html_url: `https://github.com/${fullName}`,
        url: api,
      });
    }
    const branchRef = /^branches\/(.+)$/.exec(rest);
    const commitRef = /^commits\/(.+)$/.exec(rest);
    const treeRef = /^git\/trees\/(.+)$/.exec(rest);
    const contentPath = /^contents\/(.+)$/.exec(rest);
    const compareRefs = /^compare\/(.+)\.\.\.(.+)$/.exec(rest);
    if (branchRef) {
      return branchRef[1] === branch
        ? send(res, 200, { name: branch, commit, protected: false })
        : notFound(res);
    }
    if (rest === "commits") {
      // No history beyond the head: GitHub lists nothing for a window with no commits.
      return resolve(url.searchParams.get("sha")) ? send(res, 200, []) : notFound(res);
    }
    if (commitRef) {
      return resolve(commitRef[1] ?? "") ? send(res, 200, { ...commit, files: [] }) : notFound(res);
    }
    if (treeRef) {
      const ref = treeRef[1] ?? "";
      const at = resolve(ref) ?? (ref === commit.commit.tree.sha ? head : undefined);
      if (!at) return notFound(res);
      const recursive = url.searchParams.has("recursive");
      const blobs = at.files
        .filter((f) => recursive || !f.path.includes("/"))
        .map((f) => ({ path: f.path, mode: "100644", type: "blob", sha: f.sha, size: f.content.length }));
      const dirs = directories(at.files.map((f) => f.path))
        .filter((d) => recursive || !d.includes("/"))
        .map((d) => ({ path: d, mode: "040000", type: "tree", sha: sha1(`tree ${at.sha} ${d}`) }));
      const tree = [...blobs, ...dirs].sort((a, b) => (a.path < b.path ? -1 : 1));
      return send(res, 200, { sha: commit.commit.tree.sha, tree, truncated: false });
    }
    if (contentPath) {
      const at = resolve(url.searchParams.get("ref"));
      if (!at) return notFound(res);
      const file = at.files.find((f) => f.path === contentPath[1]);
      if (!file) return notFound(res);
      return send(res, 200, {
        type: "file",
        encoding: "base64",
        size: file.content.length,
        name: file.path.split("/").pop(),
        path: file.path,
        sha: file.sha,
        content: file.content.toString("base64"),
        url: `${api}/contents/${file.path}?ref=${at.sha}`,
      });
    }
    if (compareRefs) {
      // Known commits only; an unknown one is not found, as GitHub answers for it.
      const from = resolve(compareRefs[1] ?? "");
      const to = resolve(compareRefs[2] ?? "");
      if (!from || !to) return notFound(res);
      const before = new Map(from.files.map((f) => [f.path, f.sha]));
      const after = new Map(to.files.map((f) => [f.path, f.sha]));
      const files = [
        ...to.files
          .filter((f) => before.get(f.path) !== f.sha)
          .map((f) => ({ filename: f.path, status: before.has(f.path) ? "modified" : "added", sha: f.sha })),
        ...from.files
          .filter((f) => !after.has(f.path))
          .map((f) => ({ filename: f.path, status: "removed", sha: f.sha })),
      ].sort((a, b) => (a.filename < b.filename ? -1 : 1));
      const order = [...earlier.map((e) => e.sha), head.sha];
      const ahead = Math.max(0, order.indexOf(to.sha) - order.indexOf(from.sha));
      return send(res, 200, {
        status: from.sha === to.sha ? "identical" : ahead > 0 ? "ahead" : "behind",
        ahead_by: ahead,
        behind_by: ahead > 0 ? 0 : order.indexOf(from.sha) - order.indexOf(to.sha),
        total_commits: ahead,
        base_commit: { ...commit, sha: from.sha },
        merge_base_commit: { ...commit, sha: from.sha },
        commits: [],
        files,
      });
    }
    if (rest === "pulls") return send(res, 200, []);
    return notFound(res);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => send(res, 500, { message: String(err) }));
  });

  return {
    server,
    listen(port = 0, host = "127.0.0.1") {
      return new Promise((done, fail) => {
        server.once("error", fail);
        server.listen(port, host, () => {
          const address = server.address();
          const actual = typeof address === "object" && address ? address.port : port;
          base = `http://${host}:${actual}`;
          done(base);
        });
      });
    },
    close() {
      return new Promise((done, fail) => server.close((err) => (err ? fail(err) : done())));
    },
  };
}

/** The sample repositories of tests/fixtures/repos under the fixtures' names and ids (T-006, D-010). */
export function sampleRepositories(reposDir: string): Record<string, MockRepository> {
  return {
    "pip-sample/repo-a": { folder: join(reposDir, "repo-a"), id: 700001 },
    "pip-sample/repo-b": { folder: join(reposDir, "repo-b"), id: 700002 },
  };
}
