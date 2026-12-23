// A `RepositoryReader` over a local folder (OQ-126): the folder is the tree of one commit, whatever the branch.
// Blob ids are Git's (SHA-1 of `blob <size>\0<content>`), so they match what GitHub reports for the same file;
// the commit id is a SHA-1 over the sorted paths and blob ids, so it changes when any file does. Commits and
// pull requests are the ones it is given. For tests and development; production reads through the provider.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { ReaderCommit, ReaderPullRequest, RepositoryFile, RepositoryReader } from "./reader.js";

export interface FolderReaderOptions {
  /** Time of the head commit; default: now. */
  committedAt?: string;
  commits?: ReaderCommit[];
  pullRequests?: ReaderPullRequest[];
}

/** Git's blob id of `content`. */
export function gitBlobSha(content: string | Buffer): string {
  const bytes = typeof content === "string" ? Buffer.from(content) : content;
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

export function folderReader(folder: string, options: FolderReaderOptions = {}): RepositoryReader {
  const committedAt = options.committedAt ?? new Date().toISOString();
  let snapshot: Promise<{ sha: string; files: RepositoryFile[]; contents: Map<string, string> }> | undefined;

  const load = () => {
    snapshot ??= (async () => {
      const contents = new Map<string, string>();
      for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const full = join(entry.parentPath, entry.name);
        contents.set(relative(folder, full).split(sep).join("/"), await readFile(full, "utf8"));
      }
      const files = [...contents]
        .map(([path, content]) => ({ path, blob_sha: gitBlobSha(content) }))
        .sort((a, b) => (a.path < b.path ? -1 : 1));
      const tree = createHash("sha1");
      for (const f of files) tree.update(`${f.path}\0${f.blob_sha}\n`);
      return { sha: tree.digest("hex"), files, contents };
    })();
    return snapshot;
  };

  const atHead = async (commitSha: string) => {
    const head = await load();
    if (commitSha !== head.sha) throw new Error(`commit ${commitSha} not found`);
    return head;
  };

  return {
    async headCommit() {
      return { sha: (await load()).sha, committed_at: committedAt };
    },
    async listFiles(commitSha) {
      return [...(await atHead(commitSha)).files];
    },
    async readFile(commitSha, path) {
      const content = (await atHead(commitSha)).contents.get(path);
      if (content === undefined) throw new Error(`${path} not found`);
      return content;
    },
    async listCommits(_branch, { since, limit }) {
      return (options.commits ?? [])
        .filter((c) => new Date(c.committed_at) >= since)
        .sort((a, b) => (a.committed_at < b.committed_at ? 1 : -1))
        .slice(0, limit);
    },
    async listOpenPullRequests() {
      return [...(options.pullRequests ?? [])];
    },
  };
}
