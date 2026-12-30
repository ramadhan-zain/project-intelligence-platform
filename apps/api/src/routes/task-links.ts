// A task's Git activity (T-043, T-044; FR-4.6, FR-4.7, FR-4.9, BR-007, BR-017; OQ-101, OQ-103, OQ-145): linked
// commits, pull requests and branches with their link source, and the delivery state derived from them when read.
// Reading needs `task.read`; linking by hand or removing a link `task.write`. A removed link stays as a manual
// suppression, so the worker's naming conventions never link that item to the task again.
import {
  addTaskLinkRoute,
  listTaskLinksRoute,
  removeTaskLinkRoute,
  type TaskGitActivity,
} from "@pip/contracts";
import {
  type Database,
  findGitItem,
  getTaskView,
  gitItemTexts,
  listTaskGitLinks,
  setManualTaskLink,
  type Task,
  type TenantTransaction,
  taskDeliveryInputs,
  withTenant,
} from "@pip/db";
import { deriveBranchState, type TaskStatus } from "@pip/domain";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../errors.js";
import { requireTask } from "../membership.js";
import type { Principal } from "../principal.js";
import { registerRoute } from "../routes.js";
import { notifyTaskChanged } from "../services/tasks.js";

export interface TaskLinkDeps {
  db: Database;
}

const WRITE_REFUSAL = "Your project role does not allow changing tasks";
const tenant = (principal: Principal, orgId: string) => ({ orgId, userId: principal.userId });
const taskNotFound = () => new HttpError("not_found", "Task not found");

/** Stands for each repository's own default branch: a task's links may span the project's repositories. */
const DEFAULT_BRANCH = "\u0000default";

/** The task's links and delivery state (OQ-103). */
export async function readTaskGit(
  tx: TenantTransaction,
  task: Pick<Task, "id" | "status">,
): Promise<TaskGitActivity> {
  const links = await listTaskGitLinks(tx, task.id);
  const inputs = await taskDeliveryInputs(tx, task.id);
  const state = deriveBranchState({
    status: task.status as TaskStatus,
    defaultBranch: DEFAULT_BRANCH,
    branches: inputs.branches.map((b) => ({
      name: b.isDefault ? DEFAULT_BRANCH : b.name,
      headSha: b.headSha,
      mergedIntoDefault: b.mergedIntoDefault,
    })),
    pullRequests: inputs.pullRequests.map((p) => ({
      number: p.number,
      state: p.state,
      baseBranch: p.intoDefault ? DEFAULT_BRANCH : "",
      mergeCommitSha: p.mergeCommitSha,
    })),
    releases: inputs.releases.map((r) => ({
      tag: r.tag,
      publishedAt: (r.publishedAt ?? new Date(0)).toISOString(),
      commitShas: r.commitShas,
    })),
  });
  return {
    task_id: task.id,
    links: links.map((l) => ({
      type: l.kind,
      id: l.id,
      repository_id: l.repositoryId,
      source: l.source as TaskGitActivity["links"][number]["source"],
      ref: l.ref,
      title: l.title,
      url: l.url,
      status: l.status,
      at: l.at.toISOString(),
    })),
    delivery: {
      canonical: state.canonical,
      stage: state.stage,
      active_branches: state.activeBranches,
      merge_commits: state.mergeCommits,
      released_in: state.releasedIn,
      completed: state.completed,
    },
  };
}

export function registerTaskLinkRoutes(app: FastifyInstance, { db }: TaskLinkDeps): void {
  registerRoute(app, listTaskLinksRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireTask(db, principal, params.taskId);
    return withTenant(db, tenant(principal, orgId), async (tx) => {
      const view = await getTaskView(tx, params.taskId);
      if (!view) throw taskNotFound();
      return readTaskGit(tx, view.task);
    });
  });

  registerRoute(app, addTaskLinkRoute, async ({ params, body, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireTask(db, principal, params.taskId, "task.write", WRITE_REFUSAL);
    return withTenant(db, tenant(principal, orgId), async (tx) => {
      const view = await getTaskView(tx, params.taskId);
      if (!view) throw taskNotFound();
      const item = await findGitItem(tx, body.type, body.repository_id, body.ref);
      if (!item || item.projectId !== view.task.projectId) {
        throw new HttpError("not_found", "No such commit, pull request or branch in the task's project");
      }
      if (await setManualTaskLink(tx, body.type, view.task.id, item, false)) {
        await notifyTaskChanged(tx, view.task, "updated");
      }
      return readTaskGit(tx, view.task);
    });
  });

  registerRoute(app, removeTaskLinkRoute, async ({ params, req }) => {
    const principal = req.principal as Principal;
    const { orgId } = await requireTask(db, principal, params.taskId, "task.write", WRITE_REFUSAL);
    return withTenant(db, tenant(principal, orgId), async (tx) => {
      const view = await getTaskView(tx, params.taskId);
      if (!view) throw taskNotFound();
      const item = await gitItemTexts(tx, params.type, params.itemId);
      if (!item || item.projectId !== view.task.projectId) {
        throw new HttpError("not_found", "No such commit, pull request or branch in the task's project");
      }
      if (await setManualTaskLink(tx, params.type, view.task.id, item, true)) {
        await notifyTaskChanged(tx, view.task, "updated");
      }
      return readTaskGit(tx, view.task);
    });
  });
}
