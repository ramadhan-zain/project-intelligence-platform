// Task association (T-043, FR-4.6, FR-4.7, BR-017, OQ-101, OQ-145) against real PostgreSQL: the GitHub fixtures go
// through the webhook intake and the event processor. The branch is linked to its task by its name, the commits by
// their messages, the pull request by its head branch (stronger than its description); a task that arrives after
// the activity naming it is linked when created; a link added by hand survives re-delivery, and one removed by hand
// is never re-created by a naming convention.
import { randomUUID } from "node:crypto";
import { createDatabase, createSql, getProjectEvent, recordEvents, withTenant } from "@pip/db";
import { processEvent } from "@pip/worker/processors";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL } from "../urls.js";
import { type GitApi, integrationOf, setPattern, signInOwner, sourceTask } from "./git-api.js";
import { createGitWorld, type GitWorld } from "./git-world.js";

let world: GitWorld;
let api: GitApi;
let task3: string;
let task1: string;

const BRANCH = "feature/TASK-3-audit-log-export";
const FIRST = "b09787a0bf639a2aac9f3b586fd0d7d845b5bfb3";
const SECOND = "cc8836d4eb7056f119546b5b1f3cdf93e75aa49c";

const appSql = createSql(TEST_APP_URL);
const { db } = createDatabase(appSql);

beforeAll(async () => {
  world = await createGitWorld("links");
  api = await signInOwner(world);
  await setPattern(world, world.repoA, "TASK-\\d+");
  await setPattern(world, world.repoB, "WEB-\\d+");
  task3 = await sourceTask(world, world.repoA, "TASK-3");
  task1 = await sourceTask(world, world.repoA, "TASK-1");
  await sourceTask(world, world.repoB, "WEB-13");
});

afterAll(async () => {
  await api.close();
  await world.close();
  await appSql.end({ timeout: 5 });
});

type Row = Record<string, unknown>;
const links = async (table: "task_commits" | "task_pull_requests" | "task_branches", item: string) => {
  const column = {
    task_commits: "commit_id",
    task_pull_requests: "pull_request_id",
    task_branches: "branch_id",
  }[table];
  const rows = (await world.owner`select t.external_id, l.source, l.suppressed from ${world.owner(table)} l
    join tasks t on t.id = l.task_id where ${world.owner(column)} = ${item} order by t.external_id`) as Row[];
  return rows.map((r) => [r.external_id, r.source, r.suppressed]);
};
const idOf = async (
  table: "commits" | "pull_requests" | "branches",
  where: string,
  value: string | number,
) => {
  const [row] = await world.owner`select id from ${world.owner(table)} where ${world.owner(where)} = ${value}
    and organization_id = ${world.org}`;
  return row?.id as string;
};

describe("links from names, messages and descriptions (FR-4.6)", () => {
  it("branch, commits and pull request link to the task they name, with the right source", async () => {
    await world.send("create.branch");
    await world.send("push");
    await world.send("pull_request.opened");
    await world.send("pull_request_review.changes_requested");
    const outcomes = await world.drain();
    expect(outcomes.every((o) => o.result === "applied")).toBe(true);

    expect(await links("task_branches", await idOf("branches", "name", BRANCH))).toEqual([
      ["TASK-3", "branch", false],
    ]);
    expect(await links("task_commits", await idOf("commits", "sha", FIRST))).toEqual([
      ["TASK-3", "message", false],
    ]);
    expect(await links("task_commits", await idOf("commits", "sha", SECOND))).toEqual([
      ["TASK-3", "message", false],
    ]);
    // Head branch, title and body all name TASK-3: one link, the strongest source.
    const [pr7] =
      await world.owner`select id from pull_requests where repository_id = ${world.repoA} and number = 7`;
    expect(await links("task_pull_requests", pr7?.id as string)).toEqual([["TASK-3", "branch", false]]);
    // Repository B's pull request names WEB-13, a task of its own integration only.
    const [pr3] =
      await world.owner`select id from pull_requests where repository_id = ${world.repoB} and number = 3`;
    expect(await links("task_pull_requests", pr3?.id as string)).toEqual([["WEB-13", "branch", false]]);
  });

  it("an id only as a whole token, and only of a known task", async () => {
    await world.send("push", {
      edit: (body) => {
        const commits = body.commits as Row[];
        body.ref = "refs/heads/main";
        body.before = SECOND;
        body.after = "a".repeat(40);
        body.commits = [
          { ...commits[0], id: "a".repeat(40), message: "Fix XTASK-3 and TASK-30, see TASK-1 and TASK-77" },
        ];
        body.head_commit = { ...commits[0], id: "a".repeat(40) };
      },
    });
    await world.drain();
    expect(await links("task_commits", await idOf("commits", "sha", "a".repeat(40)))).toEqual([
      ["TASK-1", "message", false],
    ]);
  });

  it("a task created after the commit that names it is linked when it arrives", async () => {
    const integration = await integrationOf(world, world.repoA);
    const payload = {
      external_id: "TASK-77",
      title: "Late task",
      status: "todo",
      source: { type: "markdown", path: "BACKLOG.md", reference: "BACKLOG.md#TASK-77" },
      updated_at: "2026-12-05T10:00:00Z",
    };
    const outcome = await withTenant(db, { orgId: world.org, userId: null }, async (tx) => {
      const { stored } = await recordEvents(tx, [
        {
          organizationId: world.org,
          projectId: world.project,
          repositoryId: world.repoA,
          integrationId: integration,
          eventType: "task.created",
          schemaVersion: 1,
          sourceType: "repository_adapter",
          sourceName: "markdown",
          adapterVersion: "1.0.0",
          entityType: "task",
          entityExternalId: "TASK-77",
          externalEventId: randomUUID(),
          occurredAt: new Date("2026-12-05T10:00:00Z"),
          sequence: null,
          payload,
          rawText: JSON.stringify(payload),
        },
      ]);
      const event = await getProjectEvent(tx, stored[0]?.id as string);
      if (!event) throw new Error("not stored");
      return processEvent(tx, event);
    });
    expect(outcome.result).toBe("applied");
    expect(await links("task_commits", await idOf("commits", "sha", "a".repeat(40)))).toEqual([
      ["TASK-1", "message", false],
      ["TASK-77", "message", false],
    ]);
  });
});

describe("manual links (FR-4.7, BR-017)", () => {
  const git = (task: string) => `/api/tasks/${task}/links`;

  it("lists a task's links with their source", async () => {
    const res = await api.call("GET", git(task3));
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(
      body.links
        .map((l: Row) => [l.type, l.ref, l.source])
        .sort((a: string[], b: string[]) => (a < b ? -1 : 1)),
    ).toEqual([
      ["branch", BRANCH, "branch"],
      ["commit", FIRST, "message"],
      ["commit", SECOND, "message"],
      ["pull_request", "#7", "branch"],
    ]);
  });

  it("a manual link survives re-delivery; a manual unlink is not re-created", async () => {
    // TASK-1 is named nowhere on the branch: linked by hand.
    const added = await api.call("POST", git(task1), {
      type: "pull_request",
      repository_id: world.repoA,
      ref: "7",
    });
    expect(added.statusCode).toBe(200);
    expect(added.json().links.map((l: Row) => [l.ref, l.source])).toContainEqual(["#7", "manual"]);

    // TASK-3's pull request and branch links removed by hand.
    const pr7 = await idOf("pull_requests", "number", 7);
    const branch = await idOf("branches", "name", BRANCH);
    expect((await api.call("DELETE", `${git(task3)}/pull_request/${pr7}`)).statusCode).toBe(200);
    const removed = await api.call("DELETE", `${git(task3)}/branch/${branch}`);
    expect(removed.json().links.map((l: Row) => l.type)).toEqual(["commit", "commit"]);

    // The same activity again: the pull request is updated, the branch pushed.
    await world.send("create.branch");
    await world.send("pull_request.synchronize");
    await world.send("push");
    const outcomes = await world.drain();
    expect(outcomes.map((o) => o.result)).toContain("applied");

    expect(await links("task_pull_requests", pr7)).toEqual([
      ["TASK-1", "manual", false],
      ["TASK-3", "manual", true],
    ]);
    expect(await links("task_branches", branch)).toEqual([["TASK-3", "manual", true]]);
    const after = await api.call("GET", git(task3));
    expect(after.json().links.map((l: Row) => l.type)).toEqual(["commit", "commit"]);
  });

  it("an unknown item or task is not found", async () => {
    const unknown = await api.call("POST", git(task1), {
      type: "commit",
      repository_id: world.repoA,
      ref: "f".repeat(40),
    });
    expect(unknown.statusCode).toBe(404);
    const stranger = await api.call("DELETE", `${git(task1)}/commit/${randomUUID()}`);
    expect(stranger.statusCode).toBe(404);
    const otherTask = await api.call("GET", git(randomUUID()));
    expect(otherTask.statusCode).toBe(404);
  });
});
