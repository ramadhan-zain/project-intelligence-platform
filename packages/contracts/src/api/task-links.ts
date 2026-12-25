// A task's Git activity (T-043, T-044; FR-4.6, FR-4.7, FR-4.9, BR-007, BR-017; OQ-101, OQ-103, OQ-145): the
// commits, pull requests and branches linked to it, with how each link came about, and its delivery state derived
// from them. Anyone who reads the task reads them; `task.write` links an item by hand or removes a link, which
// keeps naming conventions from linking that item again.
import { z } from "zod";
import { CanonicalTaskStatus } from "../enums.js";
import { defineRoute } from "./route.js";

const TaskParams = z.object({ taskId: z.uuid() });

export const GIT_LINK_TYPES = ["commit", "pull_request", "branch"] as const;
export const GitLinkType = z.enum(GIT_LINK_TYPES);
export type GitLinkType = z.infer<typeof GitLinkType>;

/** How a link came about, strongest first (OQ-101). */
export const GIT_LINK_SOURCE_VALUES = ["manual", "adapter", "branch", "description", "message"] as const;

export const TaskGitLink = z.object({
  type: GitLinkType,
  id: z.uuid(),
  repository_id: z.uuid(),
  source: z.enum(GIT_LINK_SOURCE_VALUES),
  /** Commit sha, `#number` or branch name. */
  ref: z.string(),
  /** Commit subject, pull request title or branch name. */
  title: z.string(),
  url: z.string().nullable(),
  /** Pull request `open` / `closed` / `merged`; branch `active` / `merged` / `deleted`; null for a commit. */
  status: z.string().nullable(),
  at: z.iso.datetime({ offset: true }),
});
export type TaskGitLink = z.infer<typeof TaskGitLink>;

export const DELIVERY_STAGES = ["none", "active_branch", "merged", "released"] as const;

/** The capability's separate states (FR-4.9, OQ-103). */
export const TaskDelivery = z.object({
  /** The task's status from its source; Git never changes it. */
  canonical: CanonicalTaskStatus,
  /** Furthest Git stage reached by the linked work. */
  stage: z.enum(DELIVERY_STAGES),
  /** Branches (by name) and open pull requests (`#n`) not merged into the default branch. */
  active_branches: z.array(z.string()),
  merge_commits: z.array(z.string()),
  /** Earliest release containing a merge commit. */
  released_in: z.string().nullable(),
  /** Canonical `done` and not only on unmerged branches (BR-007). */
  completed: z.boolean(),
});
export type TaskDelivery = z.infer<typeof TaskDelivery>;

export const TaskGitActivity = z.object({
  task_id: z.uuid(),
  links: z.array(TaskGitLink),
  delivery: TaskDelivery,
});
export type TaskGitActivity = z.infer<typeof TaskGitActivity>;

export const AddTaskGitLinkBody = z.object({
  type: GitLinkType,
  /** A repository of the task's project. */
  repository_id: z.uuid(),
  /** Commit sha (full), pull request number, or branch name. */
  ref: z.string().trim().min(1).max(255),
});
export type AddTaskGitLinkBody = z.infer<typeof AddTaskGitLinkBody>;

export const listTaskLinksRoute = defineRoute({
  method: "GET",
  path: "/api/tasks/:taskId/links",
  operationId: "listTaskLinks",
  summary:
    "Linked commits, pull requests and branches with their link source, and the delivery state (FR-4.6, FR-4.9)",
  tag: "tasks",
  auth: "member",
  params: TaskParams,
  responses: { 200: TaskGitActivity },
  errors: ["validation_failed", "unauthorized", "not_found"],
});

export const addTaskLinkRoute = defineRoute({
  method: "POST",
  path: "/api/tasks/:taskId/links",
  operationId: "addTaskLink",
  summary: "Link a commit, pull request or branch to the task by hand (task.write; FR-4.7, OQ-101)",
  tag: "tasks",
  auth: "member",
  params: TaskParams,
  body: AddTaskGitLinkBody,
  responses: { 200: TaskGitActivity },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const removeTaskLinkRoute = defineRoute({
  method: "DELETE",
  path: "/api/tasks/:taskId/links/:type/:itemId",
  operationId: "removeTaskLink",
  summary: "Remove a link; naming conventions never link the item to the task again (task.write; OQ-101)",
  tag: "tasks",
  auth: "member",
  params: TaskParams.extend({ type: GitLinkType, itemId: z.uuid() }),
  responses: { 200: TaskGitActivity },
  errors: ["validation_failed", "unauthorized", "forbidden", "not_found"],
});

export const TASK_GIT_ROUTES = [listTaskLinksRoute, addTaskLinkRoute, removeTaskLinkRoute] as const;
