// The GitHub `RepositoryReader` (T-040, OQ-034, OQ-126): reads a repository through the REST API with the App's
// installation token. `apiUrl` is `https://api.github.com`, or the mock's base URL in dev and CI (T-045). No
// GitHub SDK: a handful of GET requests (providers-behind-adapters).
import type {
  ChangedFile,
  ReaderCommit,
  ReaderFactory,
  ReaderIssue,
  ReaderPullRequest,
  RepositoryDescription,
  RepositoryFile,
  RepositoryReader,
} from "../../sync/reader.js";
import { type FetchLike, type GithubAppCredentials, installationTokens } from "./app-auth.js";

/** Thrown for an unexpected answer; `status` 404 means GitHub does not know the ref, path or repository. */
export class GithubApiError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
  ) {
    super(`GitHub GET ${path}: HTTP ${status}`);
    this.name = "GithubApiError";
  }
}

export interface GithubReaderOptions {
  apiUrl: string;
  /** `owner/name`. */
  fullName: string;
  /** The installation token for each request; absent against the mock, which checks none. */
  token?: () => Promise<string>;
  fetch?: FetchLike;
}

type Json = Record<string, unknown>;
const PAGE = 100;
/** Most pages of open pull requests read (10 000). */
const MAX_PAGES = 100;

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export function githubReader(options: GithubReaderOptions): RepositoryReader {
  const fetchImpl = options.fetch ?? fetch;
  const repo = `/repos/${options.fullName.split("/").map(encodeURIComponent).join("/")}`;

  async function get<T>(path: string, accept404 = false): Promise<T | null> {
    const headers: Record<string, string> = {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "pip-worker",
    };
    if (options.token) headers.authorization = `Bearer ${await options.token()}`;
    const res = await fetchImpl(`${options.apiUrl}${path}`, { headers });
    if (res.status === 404 && accept404) return null;
    if (!res.ok) throw new GithubApiError(res.status, path);
    return (await res.json()) as T;
  }
  const must = async <T>(path: string) => (await get<T>(path)) as T;

  return {
    async describe(): Promise<RepositoryDescription> {
      const body = await must<Json>(repo);
      return {
        id: String(body.id),
        full_name: String(body.full_name),
        default_branch: String(body.default_branch),
      };
    },

    async headCommit(branch) {
      const body = await must<{ commit: { sha: string; commit: { committer?: Json; author?: Json } } }>(
        `${repo}/branches/${encodePath(branch)}`,
      );
      const meta = body.commit.commit;
      const date = (meta.committer?.date ?? meta.author?.date) as string;
      return { sha: body.commit.sha, committed_at: new Date(date).toISOString() };
    },

    async listFiles(commitSha) {
      const body = await must<{ tree: { path: string; type: string; sha: string }[]; truncated: boolean }>(
        `${repo}/git/trees/${encodeURIComponent(commitSha)}?recursive=1`,
      );
      if (body.truncated)
        throw new Error(`GitHub tree of ${commitSha} is truncated; the repository is too large`);
      return body.tree
        .filter((e) => e.type === "blob")
        .map((e): RepositoryFile => ({ path: e.path, blob_sha: e.sha }))
        .sort((a, b) => (a.path < b.path ? -1 : 1));
    },

    async readFile(commitSha, path) {
      const body = await must<{ content?: string; encoding?: string; type?: string }>(
        `${repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(commitSha)}`,
      );
      if (body.type !== "file" || body.encoding !== "base64" || body.content === undefined) {
        throw new Error(`GitHub returned no content for ${path} at ${commitSha}`);
      }
      return Buffer.from(body.content, "base64").toString("utf8");
    },

    async listCommits(branch, { since, limit }) {
      const out: ReaderCommit[] = [];
      for (let page = 1; out.length < limit; page++) {
        const query = `sha=${encodeURIComponent(branch)}&since=${since.toISOString()}&per_page=${PAGE}&page=${page}`;
        const items = await must<Json[]>(`${repo}/commits?${query}`);
        for (const item of items) {
          const commit = item.commit as { message: string; author?: Json; committer?: Json };
          out.push({
            sha: String(item.sha),
            message: commit.message,
            author_name: String(commit.author?.name ?? ""),
            author_email: (commit.author?.email as string | undefined) ?? null,
            author_login: ((item.author as Json | null)?.login as string | undefined) ?? null,
            committed_at: new Date(String(commit.committer?.date ?? commit.author?.date)).toISOString(),
            url: (item.html_url as string | undefined) ?? null,
          });
        }
        if (items.length < PAGE) break;
      }
      return out.slice(0, limit);
    },

    async listOpenPullRequests() {
      const out: ReaderPullRequest[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const items = await must<Json[]>(`${repo}/pulls?state=open&per_page=${PAGE}&page=${page}`);
        for (const pr of items) {
          const head = pr.head as Json;
          const base = pr.base as Json;
          const user = (pr.user as Json | null) ?? {};
          out.push({
            number: Number(pr.number),
            title: String(pr.title),
            ...(typeof pr.body === "string" ? { body: pr.body } : {}),
            head_branch: String(head.ref),
            base_branch: String(base.ref),
            head_sha: (head.sha as string | undefined) ?? null,
            author_name: null,
            author_login: (user.login as string | undefined) ?? null,
            url: String(pr.html_url),
            created_at: new Date(String(pr.created_at)).toISOString(),
          });
        }
        if (items.length < PAGE) break;
      }
      return out;
    },

    async listIssues() {
      const out: ReaderIssue[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const items = await must<Json[]>(`${repo}/issues?state=all&per_page=${PAGE}&page=${page}`);
        for (const issue of items) {
          // The issues list holds pull requests too; they are the Git provider's, not tasks.
          if (issue.pull_request) continue;
          const assignee = ((issue.assignees as Json[] | undefined)?.[0] ?? issue.assignee) as Json | null;
          out.push({
            number: Number(issue.number),
            title: String(issue.title ?? ""),
            body: typeof issue.body === "string" ? issue.body : null,
            state: issue.state === "closed" ? "closed" : "open",
            state_reason: typeof issue.state_reason === "string" ? issue.state_reason : null,
            labels: ((issue.labels as unknown[]) ?? []).flatMap((l) =>
              typeof l === "string"
                ? [l]
                : typeof (l as Json)?.name === "string"
                  ? [String((l as Json).name)]
                  : [],
            ),
            assignee: typeof assignee?.login === "string" ? assignee.login : null,
            url: String(issue.html_url),
            updated_at: new Date(String(issue.updated_at)).toISOString(),
          });
        }
        if (items.length < PAGE) break;
      }
      return out;
    },

    async compare(base, head) {
      const body = await get<{ status: string; files?: Json[] }>(
        `${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
        true,
      );
      // Unknown base (force push, history rewritten) or a diff GitHub cuts at 300 files: read the whole tree.
      if (!body || body.status === "diverged" || (body.files?.length ?? 0) >= 300) return null;
      return (body.files ?? []).map((f): ChangedFile => {
        const status = String(f.status);
        return {
          path: String(f.filename),
          status:
            status === "removed"
              ? "removed"
              : status === "added"
                ? "added"
                : status === "renamed"
                  ? "renamed"
                  : "modified",
          ...(typeof f.previous_filename === "string" ? { previous_path: f.previous_filename } : {}),
        };
      });
    },
  };
}

export interface GithubReaderFactoryOptions {
  apiUrl: string;
  /** Without credentials requests carry no token: for the mock only. */
  credentials?: GithubAppCredentials;
  fetch?: FetchLike;
}

/** The worker's reader factory for GitHub repositories: the installation id comes from the integration. */
export function githubReaderFactory(options: GithubReaderFactoryOptions): ReaderFactory {
  const tokens = options.credentials
    ? installationTokens(options.apiUrl, options.credentials, options.fetch)
    : null;
  return (target) => {
    if (target.provider !== "github") throw new Error(`no repository reader for provider ${target.provider}`);
    const installationId = (target.configuration as { github?: { installation_id?: unknown } } | undefined)
      ?.github?.installation_id;
    if (tokens && typeof installationId !== "number") {
      throw new Error(
        `integration ${target.integrationId} has no GitHub installation; install the App on it`,
      );
    }
    return githubReader({
      apiUrl: options.apiUrl,
      fullName: target.externalId,
      ...(tokens ? { token: () => tokens(installationId as number) } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  };
}
