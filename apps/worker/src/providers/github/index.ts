// GitHub provider of the worker (T-040): App authentication and the repository reader.
import type { ReaderFactory } from "../../sync/reader.js";
import { githubReaderFactory } from "./reader.js";

export { appJwt, type GithubAppCredentials, installationTokens } from "./app-auth.js";
export { GithubApiError, type GithubReaderOptions, githubReader, githubReaderFactory } from "./reader.js";

export const GITHUB_API_URL = "https://api.github.com";

/**
 * The reader factory the environment configures: `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` for GitHub (or
 * `GITHUB_API_URL`), or `GITHUB_API_URL` alone for the mock (T-045), which checks no token. Null otherwise.
 */
export function githubReaderFromEnv(env: NodeJS.ProcessEnv): ReaderFactory | null {
  const appId = env.GITHUB_APP_ID;
  const privateKey = env.GITHUB_APP_PRIVATE_KEY;
  const apiUrl = (env.GITHUB_API_URL || GITHUB_API_URL).replace(/\/$/, "");
  if (appId && privateKey) return githubReaderFactory({ apiUrl, credentials: { appId, privateKey } });
  if (env.GITHUB_API_URL) return githubReaderFactory({ apiUrl });
  return null;
}
