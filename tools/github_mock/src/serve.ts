// Serves the GitHub REST mock over the sample repositories (T-045). GITHUB_MOCK_PORT, default 8090;
// GITHUB_MOCK_REPOS, a folder holding `repo-a` and `repo-b` instead of the fixtures (`.uat/repos` for UAT, T-106).
// Usage: node --import tsx tools/github_mock/src/serve.ts
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGithubMock, sampleRepositories } from "./server.js";

const reposDir =
  process.env.GITHUB_MOCK_REPOS ||
  join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "tests", "fixtures", "repos");
const mock = createGithubMock(sampleRepositories(reposDir));
const url = await mock.listen(Number(process.env.GITHUB_MOCK_PORT ?? 8090), process.env.GITHUB_MOCK_HOST);
console.log(`GitHub mock on ${url} (pip-sample/repo-a, pip-sample/repo-b)`);
