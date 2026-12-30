// Repository contract schemas (T-033, FR-1.6, OQ-075, OQ-076).
import {
  API_ERROR_STATUS,
  githubRepositoryUrl,
  githubUrlMatches,
  INTEGRATION_STATUSES,
  REPOSITORY_PROVIDERS,
  RegisterRepositoryBody,
  repositoryUrl,
  repositoryUrlMatches,
} from "@pip/contracts";
import * as db from "@pip/db";
import { describe, expect, it } from "vitest";

const parse = (body: object) => RegisterRepositoryBody.safeParse(body);
const issuePaths = (body: object) => {
  const res = parse(body);
  return res.success ? [] : res.error.issues.map((i) => i.path.join("."));
};

describe("RegisterRepositoryBody (FR-1.6, OQ-076)", () => {
  it("defaults the branch, leaves the url to the server and drops read-only fields", () => {
    expect(
      RegisterRepositoryBody.parse({
        provider: "github",
        external_id: " acme/api-repo ",
        integration_status: "active",
        last_synced_at: "2026-12-18T10:00:00Z",
      }),
    ).toEqual({ provider: "github", external_id: "acme/api-repo", default_branch: "main" });
  });

  it("takes a matching url and a branch name", () => {
    for (const url of [
      "https://github.com/acme/api-repo",
      "https://github.com/Acme/API-Repo",
      "https://github.com/acme/api-repo/",
      "https://github.com/acme/api-repo.git",
    ]) {
      expect(parse({ provider: "github", external_id: "acme/api-repo", url }).success, url).toBe(true);
    }
    expect(
      RegisterRepositoryBody.parse({
        provider: "github",
        external_id: "acme/web",
        default_branch: "release/2.x",
      }),
    ).toMatchObject({ default_branch: "release/2.x" });
  });

  it.each([
    "acme",
    "acme/",
    "/repo",
    "-acme/repo",
    "acme-/repo",
    "acme/re po",
    "acme/..",
    "acme/.",
    "a/b/c",
    `${"a".repeat(40)}/repo`,
    `acme/${"r".repeat(101)}`,
  ])("refuses external_id %j", (externalId) => {
    expect(issuePaths({ provider: "github", external_id: externalId })).toContain("external_id");
  });

  it.each([
    "https://github.com/acme/other",
    "https://gitlab.com/acme/api-repo",
    "http://github.com/acme/api-repo",
    "not a url",
  ])("refuses url %j for acme/api-repo", (url) => {
    expect(issuePaths({ provider: "github", external_id: "acme/api-repo", url })).toContain("url");
  });

  it.each([
    "",
    "-main",
    "/main",
    "main/",
    "main.",
    "main.lock",
    ".hidden",
    "feat/.x",
    "a..b",
    "a//b",
    "a@{b",
    "has space",
    "a~b",
    "a^b",
    "a:b",
    "a?b",
    "a*b",
    "a[b",
    "a\\b",
    "a\u0007b",
    "a\u007fb",
  ])("refuses default_branch %j", (branch) => {
    expect(issuePaths({ provider: "github", external_id: "acme/api", default_branch: branch })).toContain(
      "default_branch",
    );
  });

  it("refuses an unknown provider", () => {
    expect(issuePaths({ provider: "bitbucket", external_id: "acme/api" })).toContain("provider");
  });

  it("takes GitLab paths with subgroups, on gitlab.com or a self-managed host (T-095, OQ-173)", () => {
    expect(issuePaths({ provider: "gitlab", external_id: "acme/platform/api" })).toEqual([]);
    expect(
      issuePaths({ provider: "gitlab", external_id: "acme/api", url: "https://git.acme.test/acme/api.git" }),
    ).toEqual([]);
    expect(issuePaths({ provider: "gitlab", external_id: "acme" })).toContain("external_id");
    expect(issuePaths({ provider: "gitlab", external_id: "acme/-api" })).toContain("external_id");
    expect(
      issuePaths({ provider: "gitlab", external_id: "acme/api", url: "https://gitlab.com/acme/other" }),
    ).toContain("url");
    expect(repositoryUrl("gitlab", "acme/platform/api")).toBe("https://gitlab.com/acme/platform/api");
    expect(repositoryUrlMatches("gitlab", "http://gitlab.com/acme/api", "acme/api")).toBe(false);
  });
});

describe("GitHub URL helpers (OQ-076)", () => {
  it("builds and matches the stored URL", () => {
    expect(githubRepositoryUrl("acme/api")).toBe("https://github.com/acme/api");
    expect(githubUrlMatches("https://github.com/ACME/api.git", "acme/api")).toBe(true);
    expect(githubUrlMatches("https://github.com/acme/api-x", "acme/api")).toBe(false);
  });
});

describe("repository enums and errors", () => {
  it("are the ones the database checks", () => {
    expect(db.REPOSITORY_PROVIDERS).toEqual(REPOSITORY_PROVIDERS);
    expect(db.INTEGRATION_STATUSES).toEqual(INTEGRATION_STATUSES);
    expect(API_ERROR_STATUS.already_registered).toBe(409);
  });
});
