// GitLab provider of the worker (T-095, FR-4.10): the repository reader over an access token.
import type { ReaderFactory } from "../../sync/reader.js";
import { gitlabReaderFactory } from "./reader.js";

export { GitlabApiError, type GitlabReaderOptions, gitlabReader, gitlabReaderFactory } from "./reader.js";

export const GITLAB_API_URL = "https://gitlab.com/api/v4";

/**
 * The reader factory the environment configures: `GITLAB_TOKEN` (with `GITLAB_API_URL` for a self-managed
 * instance), or `GITLAB_API_URL` alone for a test double, which checks no token. Null otherwise.
 */
export function gitlabReaderFromEnv(env: NodeJS.ProcessEnv): ReaderFactory | null {
  const token = env.GITLAB_TOKEN;
  const apiUrl = (env.GITLAB_API_URL || GITLAB_API_URL).replace(/\/$/, "");
  if (token) return gitlabReaderFactory({ apiUrl, token });
  if (env.GITLAB_API_URL) return gitlabReaderFactory({ apiUrl });
  return null;
}
