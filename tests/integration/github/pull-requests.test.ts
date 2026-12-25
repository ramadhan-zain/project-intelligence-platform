// Pull request sync (T-042, FR-4.3, FR-4.5, OQ-142) against real PostgreSQL: the GitHub fixtures go through the
// webhook intake and the event processor. The story of repo-a #7 ends merged with its four transitions in
// history; delivered in reverse it ends the same, because GitHub's time and the action order decide, not arrival.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGitWorld, type GitWorld } from "./git-world.js";

let world: GitWorld;

beforeAll(async () => {
  world = await createGitWorld("prs");
});

afterAll(async () => {
  await world.close();
});

const STORY = [
  "pull_request.opened",
  "pull_request.synchronize",
  "pull_request_review.approved",
  "pull_request.closed.merged",
] as const;

const pullRequest = async (repositoryId: string, number: number) => {
  const [row] =
    await world.owner`select * from pull_requests where repository_id = ${repositoryId} and number = ${number}`;
  return row;
};

const history = async (repositoryId: string, number: number) =>
  world.owner`select h.action, h.status, h.occurred_at from pull_request_status_history h
    join pull_requests p on p.id = h.pull_request_id
    where p.repository_id = ${repositoryId} and p.number = ${number}
    order by h.occurred_at, h.created_at`;

/** Renumbers a pull request fixture, so the same story can be told again on another number. */
const renumber = (number: number) => (body: Record<string, unknown>) => {
  (body.pull_request as Record<string, unknown>).number = number;
};

describe("fixture sequence (FR-4.5)", () => {
  it("opened → updated → approved → merged ends merged with the full history", async () => {
    for (const fixture of STORY) await world.send(fixture);
    const outcomes = await world.drain();
    expect(outcomes.map((o) => [o.event.eventType, o.result])).toEqual(
      STORY.map(() => ["git.pull_request", "applied"]),
    );

    const pr = await pullRequest(world.repoA, 7);
    expect(pr).toMatchObject({
      status: "merged",
      head_branch: "feature/TASK-3-audit-log-export",
      base_branch: "main",
      author_login: "sample-dev",
    });
    expect(pr?.title).toContain("TASK-3");
    expect(pr?.merged_at?.toISOString()).toBe("2026-12-01T15:00:00.000Z");
    expect(pr?.closed_at?.toISOString()).toBe("2026-12-01T15:00:00.000Z");
    expect(pr?.merge_commit_sha).toMatch(/^[0-9a-f]{40}$/);

    expect(
      (await history(world.repoA, 7)).map((h) => [h.action, h.status, h.occurred_at.toISOString()]),
    ).toEqual([
      ["opened", "open", "2026-12-01T10:30:00.000Z"],
      ["updated", "open", "2026-12-01T11:00:00.000Z"],
      ["approved", "open", "2026-12-01T14:00:00.000Z"],
      ["merged", "merged", "2026-12-01T15:00:00.000Z"],
    ]);
  });

  it("changes requested, then closed without merging, ends closed (repo-b #3)", async () => {
    await world.send("pull_request_review.changes_requested");
    await world.send("pull_request.closed.unmerged");
    await world.drain();
    const pr = await pullRequest(world.repoB, 3);
    expect(pr).toMatchObject({ status: "closed", merged_at: null, merge_commit_sha: null });
    expect(pr?.closed_at?.toISOString()).toBe("2026-12-02T10:00:00.000Z");
    // The review names the reviewer; the close carries the pull request's author.
    expect(pr?.author_login).not.toBe("sample-reviewer");
    expect((await history(world.repoB, 3)).map((h) => [h.action, h.status])).toEqual([
      ["changes_requested", "open"],
      ["closed", "closed"],
    ]);
  });

  it("a redelivery adds no history and changes nothing", async () => {
    const before = await pullRequest(world.repoA, 7);
    const answer = await world.send("pull_request.opened", {
      delivery: "dae6862d-db92-5cac-976f-1280ec6ccf37",
    });
    const again = await world.send("pull_request.opened", {
      delivery: "dae6862d-db92-5cac-976f-1280ec6ccf37",
    });
    expect(answer.stored).toBe(1);
    expect(again).toMatchObject({ stored: 0, duplicates: 1 });
    await world.drain();
    // A late `opened` is history, never the state: #7 stays merged.
    expect(await pullRequest(world.repoA, 7)).toMatchObject({ status: "merged", title: before?.title });
    expect((await history(world.repoA, 7)).filter((h) => h.action === "opened")).toHaveLength(2);
  });
});

describe("out-of-order delivery (OQ-142)", () => {
  it("the same story delivered in reverse ends in the same state and history", async () => {
    for (const fixture of [...STORY].reverse()) await world.send(fixture, { edit: renumber(8) });
    const outcomes = await world.drain();
    expect(outcomes.every((o) => o.result === "applied")).toBe(true);

    const inOrder = await pullRequest(world.repoA, 7);
    const reversed = await pullRequest(world.repoA, 8);
    const state = (pr: Record<string, unknown> | undefined) => {
      const { id: _id, number: _n, created_at: _c, updated_at: _u, ...rest } = pr ?? {};
      return rest;
    };
    expect(state(reversed)).toEqual(state(inOrder));
    expect((await history(world.repoA, 8)).map((h) => [h.action, h.status])).toEqual([
      ["opened", "open"],
      ["updated", "open"],
      ["approved", "open"],
      ["merged", "merged"],
    ]);
  });

  it("a review arriving after the merge does not reopen it", async () => {
    await world.send("pull_request.closed.merged", { edit: renumber(9) });
    await world.send("pull_request_review.approved", { edit: renumber(9) });
    await world.drain();
    expect(await pullRequest(world.repoA, 9)).toMatchObject({ status: "merged" });
  });

  it("actions with the same GitHub time are ordered by stage: the merge wins", async () => {
    const at = "2026-12-03T12:00:00Z";
    const stamp = (body: Record<string, unknown>) => {
      renumber(10)(body);
      (body.pull_request as Record<string, unknown>).updated_at = at;
    };
    await world.send("pull_request.closed.merged", { edit: stamp });
    await world.send("pull_request.synchronize", { edit: stamp });
    await world.drain();
    expect(await pullRequest(world.repoA, 10)).toMatchObject({ status: "merged" });
  });

  it("an edit of a closed pull request is not consumed, so it cannot reopen it", async () => {
    const answer = await world.send("pull_request.opened", {
      edit: (body) => {
        body.action = "edited";
        renumber(9)(body);
        (body.pull_request as Record<string, unknown>).state = "closed";
      },
    });
    expect(answer).toMatchObject({ result: "ignored" });
    expect(await pullRequest(world.repoA, 9)).toMatchObject({ status: "merged" });
  });

  it("an edit of an open pull request updates its title", async () => {
    await world.send("pull_request.opened", { edit: renumber(11) });
    await world.send("pull_request.opened", {
      edit: (body) => {
        body.action = "edited";
        renumber(11)(body);
        const pr = body.pull_request as Record<string, unknown>;
        pr.title = "TASK-3 Audit log export (renamed)";
        pr.updated_at = "2026-12-01T10:45:00Z";
      },
    });
    await world.drain();
    expect(await pullRequest(world.repoA, 11)).toMatchObject({
      status: "open",
      title: "TASK-3 Audit log export (renamed)",
    });
    expect((await history(world.repoA, 11)).map((h) => h.action)).toEqual(["opened", "updated"]);
  });
});
