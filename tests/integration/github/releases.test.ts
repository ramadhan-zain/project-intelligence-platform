// Release detection and branch states (T-044, FR-4.9, BR-007, OQ-018, OQ-103, OQ-145) against real PostgreSQL:
// the GitHub fixtures go through the webhook intake and the event processor, with a provider reader that lists
// the commits reachable from a tag. A task whose only work is an open pull request is on an active branch and
// never complete, even when its source says done; merged into the default branch it is merged; a release marks
// only the known commits reachable from its tag, each with the first release that contains it.
import type { ProcessorPorts } from "@pip/worker/processors";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type GitApi, setPattern, signInOwner, sourceTask } from "./git-api.js";
import { createGitWorld, type GitWorld } from "./git-world.js";

let world: GitWorld;
let api: GitApi;
let task3: string;

const FIRST = "b09787a0bf639a2aac9f3b586fd0d7d845b5bfb3";
const SECOND = "cc8836d4eb7056f119546b5b1f3cdf93e75aa49c";
const MERGE = "3bada7302aeca9384bda42580f08e2837eff35c1";
const STRANGER = "e".repeat(40);

/** A reader whose tags reach the listed commits; records what it was asked. */
function readerWith(tags: Record<string, string[]>) {
  const asked: { ref: string; since: Date; limit: number }[] = [];
  const ports: ProcessorPorts = {
    releaseReader: async () => ({
      async listCommits(ref, options) {
        asked.push({ ref, ...options });
        return (tags[ref] ?? []).map((sha) => ({ sha }));
      },
    }),
  };
  return { ports, asked };
}

beforeAll(async () => {
  world = await createGitWorld("releases");
  api = await signInOwner(world);
  await setPattern(world, world.repoA, "TASK-\\d+");
  task3 = await sourceTask(world, world.repoA, "TASK-3", "done");
});

afterAll(async () => {
  await api.close();
  await world.close();
});

const delivery = async () => (await api.call("GET", `/api/tasks/${task3}/links`)).json().delivery;
const released = async (tag: string) =>
  (
    await world.owner`select c.sha from release_commits c join releases r on r.id = c.release_id
      where r.repository_id = ${world.repoA} and r.tag = ${tag} order by c.sha`
  ).map((r) => r.sha);

describe("branch states (FR-4.9, BR-007)", () => {
  it("a task with only an open pull request is on an active branch, never complete", async () => {
    await world.send("create.branch");
    await world.send("push");
    await world.send("pull_request.opened");
    await world.drain();
    expect(await delivery()).toEqual({
      canonical: "done",
      stage: "active_branch",
      active_branches: ["feature/TASK-3-audit-log-export", "#7"],
      merge_commits: [],
      released_in: null,
      completed: false,
    });
  });

  it("merged into the default branch: the branch is merged and the task complete", async () => {
    await world.send("pull_request.closed.merged");
    await world.drain();
    const [branch] = await world.owner`select merged_into_default, merged_at from branches
      where repository_id = ${world.repoA} and name = 'feature/TASK-3-audit-log-export'`;
    expect(branch?.merged_into_default).toBe(true);
    expect(branch?.merged_at).toEqual(new Date("2026-12-01T15:00:00Z"));
    expect(await delivery()).toMatchObject({
      stage: "merged",
      active_branches: [],
      merge_commits: [MERGE, SECOND],
      released_in: null,
      completed: true,
    });
  });
});

describe("release detection (OQ-018)", () => {
  it("without a provider reader the release is stored and its contents wait for a replay", async () => {
    await world.send("release.published", { delivery: "release-no-reader" });
    const [outcome] = await world.drain();
    expect([outcome?.result, outcome?.reason]).toEqual(["failed", "no_release_reader"]);
    expect(await released("v1.0.0")).toEqual([]);
  });

  it("marks only the known commits reachable from the tag", async () => {
    // v1.0.0 reaches the merge commit and the first commit, plus one the platform never saw; not the second.
    const { ports, asked } = readerWith({ "v1.0.0": [MERGE, FIRST, STRANGER] });
    await world.send("release.published");
    const [outcome] = await world.drain(ports);
    expect(outcome?.result).toBe("applied");
    expect(asked.map((a) => a.ref)).toEqual(["v1.0.0"]);
    // From a day before the oldest candidate (the first commit, 10:05).
    expect(asked[0]?.since).toEqual(new Date("2026-11-30T10:05:00Z"));
    expect(await released("v1.0.0")).toEqual([MERGE, FIRST].sort());

    const [row] = await world.owner`select tag, name, published_at, target_commitish from releases
      where repository_id = ${world.repoA}`;
    expect(row).toMatchObject({
      tag: "v1.0.0",
      name: "v1.0.0",
      published_at: new Date("2026-12-01T16:00:00Z"),
      target_commitish: "main",
    });
    expect(await delivery()).toMatchObject({ stage: "released", released_in: "v1.0.0", completed: true });
  });

  it("a later release records only what no earlier release contains", async () => {
    const { ports } = readerWith({ "v1.1.0": [MERGE, FIRST, SECOND] });
    await world.send("release.published", {
      edit: (body) => {
        const release = body.release as Record<string, unknown>;
        release.tag_name = "v1.1.0";
        release.name = "v1.1.0";
        release.id = 99;
        release.published_at = "2026-12-08T16:00:00Z";
      },
    });
    await world.drain(ports);
    expect(await released("v1.1.0")).toEqual([SECOND]);
    expect(await released("v1.0.0")).toEqual([MERGE, FIRST].sort());
    expect((await delivery()).released_in).toBe("v1.0.0");
  });
});
