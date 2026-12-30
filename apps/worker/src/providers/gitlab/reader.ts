// The GitLab `RepositoryReader` (T-095, FR-4.10, OQ-173): reads a repository through the REST API v4 with an access
// token (`PRIVATE-TOKEN`), the counterpart of providers/github/reader.ts behind the same port. `apiUrl` is
// `https://gitlab.com/api/v4`, a self-managed instance's, or a test double's. No GitLab SDK: a handful of GETs.
import type {
  ChangedFile,
  ReaderCommit,
  ReaderFactory,
  ReaderPullRequest,
  RepositoryDescription,
  RepositoryFile,
  RepositoryReader,
} from "../../sync/reader.js";

export type FetchLike = (url: string, init?: { headers?: Record<string, string> }) => Promise<Response>;

/** Thrown for an unexpected answer; `status` 404 means GitLab does not know the ref, path or project. */
export class GitlabApiError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
  ) {
    super(`GitLab GET ${path}: HTTP ${status}`);
    this.name = "GitlabApiError";
  }
}

export interface GitlabReaderOptions {
  apiUrl: string;
  /** `path_with_namespace`, or GitLab's numeric project id. */
  project: string | number;
  token?: string;
  fetch?: FetchLike;
}

type Json = Record<string, unknown>;
const PAGE = 100;
/** Most pages read of a list (10 000 entries; a tree of 100 000). */
const MAX_PAGES = 100;
const MAX_TREE_PAGES = 1000;
/** A compare GitLab cuts (`overflow`) or longer than this is read as the whole tree instead. */
const MAX_COMPARE_FILES = 1000;

const iso = (value: unknown) => new Date(String(value)).toISOString();

export function gitlabReader(options: GitlabReaderOptions): RepositoryReader {
  const fetchImpl = options.fetch ?? fetch;
  const project = `/projects/${encodeURIComponent(String(options.project))}`;

  async function get<T>(path: string, accept404 = false): Promise<T | null> {
    const headers: Record<string, string> = { accept: "application/json", "user-agent": "pip-worker" };
    if (options.token) headers["private-token"] = options.token;
    const res = await fetchImpl(`${options.apiUrl}${path}`, { headers });
    if (res.status === 404 && accept404) return null;
    if (!res.ok) throw new GitlabApiError(res.status, path);
    return (await res.json()) as T;
  }
  const must = async <T>(path: string) => (await get<T>(path)) as T;

  /** Every page of a list endpoint, `per_page` 100, until a short page or `maxPages`. */
  async function all(path: string, maxPages = MAX_PAGES): Promise<Json[]> {
    const out: Json[] = [];
    const sep = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= maxPages; page++) {
      const items = await must<Json[]>(`${path}${sep}per_page=${PAGE}&page=${page}`);
      out.push(...items);
      if (items.length < PAGE) return out;
    }
    if (maxPages === MAX_TREE_PAGES) throw new Error(`GitLab tree of ${path} is too large`);
    return out;
  }

  return {
    async describe(): Promise<RepositoryDescription> {
      const body = await must<Json>(project);
      return {
        id: String(body.id),
        full_name: String(body.path_with_namespace),
        default_branch: String(body.default_branch),
      };
    },

    async headCommit(branch) {
      const body = await must<{ commit: { id: string; committed_date?: string; authored_date?: string } }>(
        `${project}/repository/branches/${encodeURIComponent(branch)}`,
      );
      return {
        sha: body.commit.id,
        committed_at: iso(body.commit.committed_date ?? body.commit.authored_date),
      };
    },

    async listFiles(commitSha) {
      const items = await all(
        `${project}/repository/tree?ref=${encodeURIComponent(commitSha)}&recursive=true`,
        MAX_TREE_PAGES,
      );
      return items
        .filter((e) => e.type === "blob")
        .map((e): RepositoryFile => ({ path: String(e.path), blob_sha: String(e.id) }))
        .sort((a, b) => (a.path < b.path ? -1 : 1));
    },

    async readFile(commitSha, path) {
      const body = await must<{ content?: string; encoding?: string }>(
        `${project}/repository/files/${encodeURIComponent(path)}?ref=${encodeURIComponent(commitSha)}`,
      );
      if (body.encoding !== "base64" || body.content === undefined) {
        throw new Error(`GitLab returned no content for ${path} at ${commitSha}`);
      }
      return Buffer.from(body.content, "base64").toString("utf8");
    },

    async listCommits(branch, { since, limit }) {
      const out: ReaderCommit[] = [];
      const base = `${project}/repository/commits?ref_name=${encodeURIComponent(branch)}&since=${since.toISOString()}`;
      for (let page = 1; out.length < limit; page++) {
        const items = await must<Json[]>(`${base}&per_page=${PAGE}&page=${page}`);
        for (const c of items) {
          out.push({
            sha: String(c.id),
            message: String(c.message ?? c.title ?? ""),
            author_name: String(c.author_name ?? ""),
            author_email: (c.author_email as string | undefined) ?? null,
            author_login: null,
            committed_at: iso(c.committed_date ?? c.authored_date),
            url: (c.web_url as string | undefined) ?? null,
          });
        }
        if (items.length < PAGE) break;
      }
      return out.slice(0, limit);
    },

    async listOpenPullRequests() {
      const items = await all(`${project}/merge_requests?state=opened`);
      return items.map((mr): ReaderPullRequest => {
        const author = (mr.author as Json | null) ?? {};
        return {
          number: Number(mr.iid),
          title: String(mr.title),
          ...(typeof mr.description === "string" ? { body: mr.description } : {}),
          head_branch: String(mr.source_branch),
          base_branch: String(mr.target_branch),
          head_sha: (mr.sha as string | undefined) ?? null,
          author_name: (author.name as string | undefined) ?? null,
          author_login: (author.username as string | undefined) ?? null,
          url: String(mr.web_url),
          created_at: iso(mr.created_at),
        };
      });
    },

    async compare(base, head) {
      const body = await get<{ diffs?: Json[]; overflow?: boolean; compare_timeout?: boolean }>(
        `${project}/repository/compare?from=${encodeURIComponent(base)}&to=${encodeURIComponent(head)}&straight=true`,
        true,
      );
      // An unknown base (force push), a diff GitLab cut or one too long: read the whole tree.
      if (!body || body.overflow || body.compare_timeout || (body.diffs?.length ?? 0) >= MAX_COMPARE_FILES) {
        return null;
      }
      return (body.diffs ?? []).map((d): ChangedFile => {
        if (d.deleted_file === true) return { path: String(d.old_path), status: "removed" };
        if (d.new_file === true) return { path: String(d.new_path), status: "added" };
        if (d.renamed_file === true) {
          return { path: String(d.new_path), status: "renamed", previous_path: String(d.old_path) };
        }
        return { path: String(d.new_path), status: "modified" };
      });
    },
  };
}

export interface GitlabReaderFactoryOptions {
  /** E.g. `https://gitlab.com/api/v4`. */
  apiUrl: string;
  /** An access token with `read_api` (and `read_repository`); absent against a test double. */
  token?: string;
  fetch?: FetchLike;
}

/** The worker's reader factory for GitLab repositories: the numeric project id when connected, else the path. */
export function gitlabReaderFactory(options: GitlabReaderFactoryOptions): ReaderFactory {
  return (target) => {
    if (target.provider !== "gitlab") throw new Error(`no repository reader for provider ${target.provider}`);
    const projectId = (target.configuration as { gitlab?: { project_id?: unknown } } | undefined)?.gitlab
      ?.project_id;
    return gitlabReader({
      apiUrl: options.apiUrl,
      project: typeof projectId === "number" ? projectId : target.externalId,
      ...(options.token ? { token: options.token } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  };
}
