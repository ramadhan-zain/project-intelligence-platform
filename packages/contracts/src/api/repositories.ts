// Repositories of a project (T-033, T-122, FR-1.6, FR-1.7, OQ-075–OQ-077). Anyone who reads the project lists them;
// owner, admin and the project's managers register, edit and remove them. Integration status and last sync are
// read-only. Removing keeps the synchronized records as history (OQ-077).
import { z } from "zod";
import { IntegrationStatus, RepositoryProvider } from "../enums.js";
import { ListQuery, listOf } from "./list.js";
import { defineRoute } from "./route.js";

const ProjectParams = z.object({ projectId: z.uuid() });
const RepositoryParams = z.object({ projectId: z.uuid(), repositoryId: z.uuid() });

/** GitHub `owner/name` (OQ-076): owner 1–39 letters, digits, inner hyphens; name 1–100 of `[A-Za-z0-9._-]`. */
const GITHUB_FULL_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

/** The URL a GitHub repository is stored under (OQ-076). */
export const githubRepositoryUrl = (externalId: string) => `https://github.com/${externalId}`;

/**
 * GitLab `group[/subgroup…]/project` (FR-4.10, OQ-173): two to twenty segments of letters, digits, `_`, `.`, `-`,
 * none starting or ending with `.` or `-`.
 */
const GITLAB_PATH =
  /^(?:[A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,253}[A-Za-z0-9_])?\/){1,19}[A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,253}[A-Za-z0-9_])?$/;

/** The URL a repository is stored under when none is given: `https://github.com/…` or `https://gitlab.com/…`. */
export function repositoryUrl(provider: RepositoryProvider, externalId: string): string {
  return provider === "gitlab" ? `https://gitlab.com/${externalId}` : githubRepositoryUrl(externalId);
}

/**
 * Whether `url` names the repository: GitHub `https://github.com/<external_id>`; GitLab any `https://` host
 * (self-managed instances) whose path is `/<external_id>`. Case-insensitive, optional trailing `/` or `.git`.
 */
export function repositoryUrlMatches(provider: RepositoryProvider, url: string, externalId: string): boolean {
  if (provider === "github") return githubUrlMatches(url, externalId);
  const bare = url.replace(/(?:\.git|\/)$/, "");
  try {
    const parsed = new URL(bare);
    return parsed.protocol === "https:" && parsed.pathname.toLowerCase() === `/${externalId.toLowerCase()}`;
  } catch {
    return false;
  }
}

/** A GitHub URL names the repository when it is `https://github.com/<external_id>`, case-insensitive, with an
 * optional trailing `/` or `.git` (OQ-076). */
export function githubUrlMatches(url: string, externalId: string): boolean {
  const bare = url.replace(/(?:\.git|\/)$/, "");
  return bare.toLowerCase() === githubRepositoryUrl(externalId).toLowerCase();
}

/**
 * A Git branch name (`git check-ref-format --branch`): no whitespace, control characters or `~^:?*[\`, no `..`,
 * `@{` or `//`, no component starting with `.`, not starting with `-` or `/`, not ending with `/`, `.` or `.lock`.
 */
const BRANCH_NAME = /^(?![-/])(?!.*(?:\.\.|@\{|\/\/|\/\.|\.lock$|[/.]$))(?!\.)[^\s~^:?*[\\\p{Cc}]+$/u;
const BranchName = z.string().trim().min(1).max(255).regex(BRANCH_NAME, "Not a valid Git branch name");

export const Repository = z.object({
  id: z.uuid(),
  project_id: z.uuid(),
  provider: RepositoryProvider,
  /** The provider's repository id; GitHub `owner/name`, GitLab `group[/subgroup…]/project`. */
  external_id: z.string(),
  /** The part of `external_id` after the last `/`, shown where a screen names the repository (OQ-076). */
  name: z.string(),
  url: z.url(),
  default_branch: z.string(),
  /** Set by synchronization (R2); `pending` until an integration runs. */
  integration_status: IntegrationStatus,
  last_synced_at: z.iso.datetime({ offset: true }).nullable(),
  /** For `PATCH` with `If-Match`. */
  version: z.number().int().positive(),
  created_at: z.iso.datetime({ offset: true }),
});
export type Repository = z.infer<typeof Repository>;

export const ListRepositoriesQuery = ListQuery;
export type ListRepositoriesQuery = z.infer<typeof ListRepositoriesQuery>;

/**
 * FR-1.6 fields of a new repository (OQ-076). `integration_status` and `last_synced_at` are not accepted:
 * synchronization sets them. `url` defaults to the provider's URL of `external_id`; `default_branch` to `main`.
 */
export const RegisterRepositoryBody = z
  .object({
    provider: RepositoryProvider,
    external_id: z.string().trim().max(1000),
    url: z.url({ protocol: /^https$/ }).optional(),
    default_branch: BranchName.default("main"),
  })
  .refine((b) => (b.provider === "gitlab" ? GITLAB_PATH : GITHUB_FULL_NAME).test(b.external_id), {
    message: "Expected owner/name (GitHub) or group/project (GitLab)",
    path: ["external_id"],
  })
  .refine((b) => b.url === undefined || repositoryUrlMatches(b.provider, b.url, b.external_id), {
    message: "url does not name the repository in external_id",
    path: ["url"],
  });
export type RegisterRepositoryBody = z.infer<typeof RegisterRepositoryBody>;

export const listRepositoriesRoute = defineRoute({
  method: "GET",
  path: "/api/projects/:projectId/repositories",
  operationId: "listRepositories",
  summary: "The project's repositories, by external id (anyone who may read the project)",
  tag: "repositories",
  auth: "member",
  params: ProjectParams,
  query: ListRepositoriesQuery,
  responses: { 200: listOf(Repository) },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const registerRepositoryRoute = defineRoute({
  method: "POST",
  path: "/api/projects/:projectId/repositories",
  operationId: "registerRepository",
  summary: "Register a repository to the project; audited (owner, admin, manager; OQ-075, OQ-076)",
  tag: "repositories",
  auth: "member",
  params: ProjectParams,
  body: RegisterRepositoryBody,
  responses: { 201: Repository },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "already_registered"],
});

/** What a manager may change on a registered repository: the default branch (T-122). */
export const UpdateRepositoryBody = z.object({ default_branch: BranchName.optional() }).strict();
export type UpdateRepositoryBody = z.infer<typeof UpdateRepositoryBody>;

export const updateRepositoryRoute = defineRoute({
  method: "PATCH",
  path: "/api/projects/:projectId/repositories/:repositoryId",
  operationId: "updateRepository",
  summary: "Change a repository's default branch with If-Match; the next sync reads it; audited (manager)",
  tag: "repositories",
  auth: "member",
  params: RepositoryParams,
  body: UpdateRepositoryBody,
  responses: { 200: Repository },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found", "version_conflict"],
});

export const removeRepositoryRoute = defineRoute({
  method: "DELETE",
  path: "/api/projects/:projectId/repositories/:repositoryId",
  operationId: "removeRepository",
  summary:
    "Remove a repository: it stops synchronizing and leaves the list; its synchronized records stay as history; audited (manager, OQ-077)",
  tag: "repositories",
  auth: "member",
  params: RepositoryParams,
  responses: { 204: z.null() },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const REPOSITORY_ROUTES = [
  listRepositoriesRoute,
  registerRepositoryRoute,
  updateRepositoryRoute,
  removeRepositoryRoute,
] as const;
