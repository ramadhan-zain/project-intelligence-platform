// Git activity: branches, commits, pull requests with status history, releases, task and decision links (T-025,
// FR-2.7, FR-2.12, FR-2.13, FR-4.8; OQ-010, OQ-039, OQ-101, OQ-109) against real PostgreSQL
// (make test-integration). Tenants are seeded as the owner; rows are written as the app role under RLS.
import { randomUUID } from "node:crypto";
import {
  branches,
  commits,
  createDatabase,
  decisionChanges,
  GIT_LINK_SOURCES,
  PULL_REQUEST_STATUSES,
  pullRequestStatusHistory,
  pullRequests,
  releases,
  type TenantTransaction,
  taskBranches,
  taskCommits,
  taskPullRequests,
} from "@pip/db";
import { LINK_SOURCES } from "@pip/domain";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

// Children first: the order rows are deleted in. History is append-only for the app role, not for the owner.
const TABLES = [
  "decision_changes",
  "task_branches",
  "task_commits",
  "task_pull_requests",
  "pull_request_status_history",
  "pull_requests",
  "commits",
  "branches",
  "releases",
  "technical_decisions",
  "tasks",
  "repositories",
  "projects",
] as const;

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const app = createDatabase(postgres(TEST_APP_URL, { max: 2 }));

// Drizzle wraps driver errors; the PostgreSQL message is on `cause`.
const pgError = (pattern: RegExp) =>
  expect.objectContaining({ cause: expect.objectContaining({ message: expect.stringMatching(pattern) }) });

interface Tenant {
  org: string;
  user: string;
  project: string;
  otherProject: string;
  repo: string;
  /** A repository of `otherProject`. */
  otherRepo: string;
  task: string;
  decision: string;
}

async function seedTenant(label: string): Promise<Tenant> {
  const t: Tenant = {
    org: randomUUID(),
    user: randomUUID(),
    project: randomUUID(),
    otherProject: randomUUID(),
    repo: randomUUID(),
    otherRepo: randomUUID(),
    task: randomUUID(),
    decision: randomUUID(),
  };
  await owner`insert into users (id, email, name) values (${t.user}, ${`${t.user}@example.test`}, ${label})`;
  await owner`insert into organizations (id, name, slug) values (${t.org}, ${label}, ${`${label}-${t.org}`})`;
  for (const project of [t.project, t.otherProject]) {
    await owner`insert into projects (id, organization_id, name) values (${project}, ${t.org}, ${label})`;
  }
  for (const [repo, project] of [
    [t.repo, t.project],
    [t.otherRepo, t.otherProject],
  ] as const) {
    await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
      values (${repo}, ${t.org}, ${project}, 'github', ${repo}, ${`https://github.com/acme/${repo}`}, 'main')`;
  }
  await owner`insert into tasks (id, organization_id, project_id, title, status)
    values (${t.task}, ${t.org}, ${t.project}, 'Task', 'todo')`;
  await owner`insert into technical_decisions (id, organization_id, project_id, title, decision, origin, author_id)
    values (${t.decision}, ${t.org}, ${t.project}, 'Use PostgreSQL', 'PostgreSQL is the source of truth', 'platform', ${t.user})`;
  return t;
}

let a: Tenant;
let b: Tenant;

beforeAll(async () => {
  a = await seedTenant("git-a");
  b = await seedTenant("git-b");
});

afterAll(async () => {
  const tenants = [a, b].filter(Boolean);
  const orgs = tenants.map((t) => t.org);
  for (const table of TABLES) await owner`delete from ${owner(table)} where organization_id = any(${orgs})`;
  await owner`delete from organizations where id = any(${orgs})`;
  await owner`delete from users where id = any(${tenants.map((t) => t.user)})`;
  await owner.end({ timeout: 5 });
  await app.sql.end({ timeout: 5 });
});

const as = <T>(t: Tenant, fn: (tx: TenantTransaction) => Promise<T>) =>
  app.withTenant({ orgId: t.org, userId: t.user }, fn);

const sha = () => randomUUID().replaceAll("-", "").padEnd(40, "0");
let prNumber = 0;

function newCommit(t: Tenant, repo = t.repo, project = t.project, changedFiles = ["src/app.ts"]) {
  return as(t, async (tx) => {
    const [row] = await tx
      .insert(commits)
      .values({
        organizationId: t.org,
        projectId: project,
        repositoryId: repo,
        sha: sha(),
        message: "TASK-1 add sign in",
        authorName: "Dev",
        authorLogin: "dev",
        committedAt: new Date("2026-12-01T10:00:00Z"),
        branch: "TASK-1-sign-in",
        changedFiles,
      })
      .returning();
    if (!row) throw new Error("no commit");
    return row;
  });
}

function newPullRequest(t: Tenant, repo = t.repo, project = t.project) {
  return as(t, async (tx) => {
    const [row] = await tx
      .insert(pullRequests)
      .values({
        organizationId: t.org,
        projectId: project,
        repositoryId: repo,
        number: ++prNumber,
        title: "TASK-1 sign in",
        headBranch: "TASK-1-sign-in",
        baseBranch: "main",
        authorLogin: "dev",
        url: `https://github.com/acme/app/pull/${prNumber}`,
      })
      .returning();
    if (!row) throw new Error("no pull request");
    return row;
  });
}

function newBranch(t: Tenant, name = `TASK-${Math.floor(Math.random() * 1e6)}-work`) {
  return as(t, async (tx) => {
    const [row] = await tx
      .insert(branches)
      .values({ organizationId: t.org, projectId: t.project, repositoryId: t.repo, name, headSha: sha() })
      .returning();
    if (!row) throw new Error("no branch");
    return row;
  });
}

it("allows the same link sources and pull request states as the domain rules", () => {
  expect([...GIT_LINK_SOURCES]).toEqual([...LINK_SOURCES]);
  expect([...PULL_REQUEST_STATUSES]).toEqual(["open", "closed", "merged"]);
});

describe("git items (FR-2.7, FR-4.8, OQ-039)", () => {
  it("stores a commit with its changed files, unique per repository and sha", async () => {
    const commit = await newCommit(a, a.repo, a.project, ["src/a.ts", "docs/b.md"]);
    expect(commit.changedFiles).toEqual(["src/a.ts", "docs/b.md"]);
    const empty = await as(a, (tx) =>
      tx
        .insert(commits)
        .values({
          organizationId: a.org,
          projectId: a.project,
          repositoryId: a.repo,
          sha: sha(),
          message: "empty",
          authorName: "Dev",
          committedAt: new Date(),
        })
        .returning(),
    );
    expect(empty[0]?.changedFiles).toEqual([]);
    await expect(
      as(a, (tx) =>
        tx.insert(commits).values({ ...commit, id: undefined, createdAt: undefined, updatedAt: undefined }),
      ),
    ).rejects.toEqual(pgError(/commits_repository_sha_key/));
  });

  it("refuses a short or upper-case sha", async () => {
    for (const bad of ["abc1234", sha().toUpperCase()]) {
      await expect(
        as(a, (tx) =>
          tx.insert(commits).values({
            organizationId: a.org,
            projectId: a.project,
            repositoryId: a.repo,
            sha: bad,
            message: "m",
            authorName: "Dev",
            committedAt: new Date(),
          }),
        ),
      ).rejects.toEqual(pgError(/commits_sha_check/));
    }
  });

  it("stores the FR-2.7 pull request fields; merged exactly when merged_at is set", async () => {
    const pr = await newPullRequest(a);
    expect(pr).toMatchObject({
      status: "open",
      headBranch: "TASK-1-sign-in",
      baseBranch: "main",
      mergedAt: null,
    });
    const mergeSha = sha();
    const [merged] = await as(a, (tx) =>
      tx
        .update(pullRequests)
        .set({ status: "merged", mergedAt: new Date(), mergeCommitSha: mergeSha })
        .where(eq(pullRequests.id, pr.id))
        .returning(),
    );
    expect(merged?.mergeCommitSha).toBe(mergeSha);
    await expect(
      as(a, (tx) => tx.update(pullRequests).set({ mergedAt: null }).where(eq(pullRequests.id, pr.id))),
    ).rejects.toEqual(pgError(/pull_requests_merged_check/));
    const open = await newPullRequest(a);
    await expect(
      as(a, (tx) => tx.update(pullRequests).set({ status: "draft" }).where(eq(pullRequests.id, open.id))),
    ).rejects.toEqual(pgError(/pull_requests_status_check/));
  });

  it("keeps pull request status history append-only for the app role", async () => {
    const pr = await newPullRequest(a);
    const row = (action: string, status: string, at: string) => ({
      organizationId: a.org,
      projectId: a.project,
      pullRequestId: pr.id,
      action,
      status,
      occurredAt: new Date(at),
      eventId: randomUUID(),
    });
    await as(a, (tx) =>
      tx
        .insert(pullRequestStatusHistory)
        .values([
          row("opened", "open", "2026-12-01T10:00:00Z"),
          row("approved", "open", "2026-12-02T10:00:00Z"),
          row("merged", "merged", "2026-12-03T10:00:00Z"),
        ]),
    );
    const history = await as(a, (tx) =>
      tx
        .select()
        .from(pullRequestStatusHistory)
        .where(eq(pullRequestStatusHistory.pullRequestId, pr.id))
        .orderBy(pullRequestStatusHistory.occurredAt),
    );
    expect(history.map((h) => [h.action, h.status])).toEqual([
      ["opened", "open"],
      ["approved", "open"],
      ["merged", "merged"],
    ]);
    const first = eq(pullRequestStatusHistory.pullRequestId, pr.id);
    await expect(
      as(a, (tx) => tx.update(pullRequestStatusHistory).set({ status: "closed" }).where(first)),
    ).rejects.toEqual(pgError(/permission denied/));
    await expect(as(a, (tx) => tx.delete(pullRequestStatusHistory).where(first))).rejects.toEqual(
      pgError(/permission denied/),
    );
    await expect(
      as(a, (tx) =>
        tx.insert(pullRequestStatusHistory).values(row("reopened", "open", "2026-12-04T00:00:00Z")),
      ),
    ).rejects.toEqual(pgError(/pull_request_status_history_action_check/));
  });

  it("keeps a branch per repository and name, and a release per repository and tag", async () => {
    const branch = await newBranch(a, "main-work");
    await expect(newBranch(a, "main-work")).rejects.toEqual(pgError(/branches_repository_name_key/));
    await expect(
      as(a, (tx) => tx.update(branches).set({ mergedAt: new Date() }).where(eq(branches.id, branch.id))),
    ).rejects.toEqual(pgError(/branches_merged_at_check/));

    const release = () =>
      as(a, (tx) =>
        tx
          .insert(releases)
          .values({
            organizationId: a.org,
            projectId: a.project,
            repositoryId: a.repo,
            tag: "v1.0.0",
            name: "1.0.0",
            publishedAt: new Date("2026-12-10T00:00:00Z"),
            targetCommitish: "main",
            targetCommitSha: sha(),
          })
          .returning(),
      );
    expect((await release())[0]).toMatchObject({ tag: "v1.0.0", name: "1.0.0" });
    await expect(release()).rejects.toEqual(pgError(/releases_repository_tag_key/));
  });
});

describe("relationships (FR-2.12, FR-2.13)", () => {
  it("lets a repository provide any one kind of item without the others", async () => {
    // a.otherRepo has only a pull request: nothing requires a commit, branch or release first.
    const pr = await newPullRequest(a, a.otherRepo, a.otherProject);
    expect(pr.repositoryId).toBe(a.otherRepo);
    const counts = await as(a, async (tx) => ({
      commits: (await tx.select().from(commits).where(eq(commits.repositoryId, a.otherRepo))).length,
      branches: (await tx.select().from(branches).where(eq(branches.repositoryId, a.otherRepo))).length,
      releases: (await tx.select().from(releases).where(eq(releases.repositoryId, a.otherRepo))).length,
    }));
    expect(counts).toEqual({ commits: 0, branches: 0, releases: 0 });
  });

  it("refuses an item whose repository belongs to another project", async () => {
    await expect(newCommit(a, a.otherRepo, a.project)).rejects.toEqual(pgError(/commits_repository_fk/));
  });

  it("links a task to commits, pull requests and branches with the link source", async () => {
    const commit = await newCommit(a);
    const pr = await newPullRequest(a);
    const branch = await newBranch(a);
    const base = { organizationId: a.org, projectId: a.project, taskId: a.task };
    await as(a, async (tx) => {
      await tx.insert(taskCommits).values({ ...base, commitId: commit.id, source: "message" });
      await tx.insert(taskPullRequests).values({ ...base, pullRequestId: pr.id, source: "description" });
      await tx.insert(taskBranches).values({ ...base, branchId: branch.id, source: "branch" });
    });
    const linked = await as(a, async (tx) => ({
      commit: (await tx.select().from(taskCommits).where(eq(taskCommits.commitId, commit.id)))[0],
      pr: (await tx.select().from(taskPullRequests).where(eq(taskPullRequests.pullRequestId, pr.id)))[0],
      branch: (await tx.select().from(taskBranches).where(eq(taskBranches.branchId, branch.id)))[0],
    }));
    expect(linked.commit).toMatchObject({ source: "message", suppressed: false, createdBy: a.user });
    expect(linked.pr?.source).toBe("description");
    expect(linked.branch?.source).toBe("branch");

    // One row per task and item: a stronger source replaces the weaker one in place (OQ-101).
    await expect(
      as(a, (tx) => tx.insert(taskCommits).values({ ...base, commitId: commit.id, source: "adapter" })),
    ).rejects.toEqual(pgError(/task_commits_task_item_key/));
    await as(a, (tx) =>
      tx
        .update(taskCommits)
        .set({ source: "manual", suppressed: true })
        .where(eq(taskCommits.commitId, commit.id)),
    );
  });

  it("refuses an unknown source, a suppressed convention link, and a link across projects", async () => {
    const commit = await newCommit(a);
    const base = { organizationId: a.org, projectId: a.project, taskId: a.task, commitId: commit.id };
    await expect(as(a, (tx) => tx.insert(taskCommits).values({ ...base, source: "guess" }))).rejects.toEqual(
      pgError(/task_commits_source_check/),
    );
    await expect(
      as(a, (tx) => tx.insert(taskCommits).values({ ...base, source: "branch", suppressed: true })),
    ).rejects.toEqual(pgError(/task_commits_suppressed_check/));

    const foreign = await newPullRequest(a, a.otherRepo, a.otherProject);
    await expect(
      as(a, (tx) =>
        tx.insert(taskPullRequests).values({
          organizationId: a.org,
          projectId: a.project,
          taskId: a.task,
          pullRequestId: foreign.id,
          source: "manual",
        }),
      ),
    ).rejects.toEqual(pgError(/task_pull_requests_item_fk/));
  });

  it("links a decision to exactly one commit or pull request of its project", async () => {
    const commit = await newCommit(a);
    const pr = await newPullRequest(a);
    const base = { organizationId: a.org, projectId: a.project, decisionId: a.decision };
    await as(a, (tx) =>
      tx.insert(decisionChanges).values([
        { ...base, commitId: commit.id, source: "agent" },
        { ...base, pullRequestId: pr.id },
      ]),
    );
    const rows = await as(a, (tx) =>
      tx.select().from(decisionChanges).where(eq(decisionChanges.decisionId, a.decision)),
    );
    expect(rows.map((r) => r.source).sort()).toEqual(["agent", "manual"]);

    await expect(as(a, (tx) => tx.insert(decisionChanges).values(base))).rejects.toEqual(
      pgError(/decision_changes_target_check/),
    );
    await expect(
      as(a, (tx) =>
        tx.insert(decisionChanges).values({ ...base, commitId: commit.id, pullRequestId: pr.id }),
      ),
    ).rejects.toEqual(pgError(/decision_changes_target_check/));
    await expect(
      as(a, (tx) => tx.insert(decisionChanges).values({ ...base, commitId: commit.id })),
    ).rejects.toEqual(pgError(/decision_changes_decision_commit_key/));
    await expect(
      as(a, (tx) => tx.insert(decisionChanges).values({ ...base, pullRequestId: pr.id, source: "branch" })),
    ).rejects.toEqual(pgError(/decision_changes_source_check/));
  });
});

describe("tenant isolation", () => {
  it("hides every git row from another organization", async () => {
    await newCommit(a);
    const seen = await as(b, async (tx) => ({
      commits: await tx.select().from(commits).where(eq(commits.organizationId, a.org)),
      pullRequests: await tx.select().from(pullRequests).where(eq(pullRequests.organizationId, a.org)),
      branches: await tx.select().from(branches).where(eq(branches.organizationId, a.org)),
      releases: await tx.select().from(releases).where(eq(releases.organizationId, a.org)),
      history: await tx
        .select()
        .from(pullRequestStatusHistory)
        .where(eq(pullRequestStatusHistory.organizationId, a.org)),
      taskCommits: await tx.select().from(taskCommits).where(eq(taskCommits.organizationId, a.org)),
      taskPullRequests: await tx
        .select()
        .from(taskPullRequests)
        .where(eq(taskPullRequests.organizationId, a.org)),
      taskBranches: await tx.select().from(taskBranches).where(eq(taskBranches.organizationId, a.org)),
      decisionChanges: await tx
        .select()
        .from(decisionChanges)
        .where(eq(decisionChanges.organizationId, a.org)),
    }));
    for (const rows of Object.values(seen)) expect(rows).toEqual([]);
    await expect(
      as(b, (tx) =>
        tx.insert(commits).values({
          organizationId: a.org,
          projectId: a.project,
          repositoryId: a.repo,
          sha: sha(),
          message: "m",
          authorName: "Dev",
          committedAt: new Date(),
        }),
      ),
    ).rejects.toEqual(pgError(/row-level security/));
  });
});
