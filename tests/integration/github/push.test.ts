// Commit and branch sync (T-041, FR-4.3, FR-4.4, FR-4.8, OQ-141) against real PostgreSQL: the GitHub fixtures go
// through the webhook intake and the event processor. A push stores its branch head and its commits with their
// changed files once, however often it is delivered; a push to the default branch that touches BACKLOG.md queues
// the incremental sync of the task source (T-053); a late push never moves a branch back.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGitWorld, type GitWorld } from "./git-world.js";

let world: GitWorld;

beforeAll(async () => {
  world = await createGitWorld("push");
});

afterAll(async () => {
  await world.close();
});

const BRANCH = "feature/TASK-3-audit-log-export";
const FIRST = "b09787a0bf639a2aac9f3b586fd0d7d845b5bfb3";
const SECOND = "cc8836d4eb7056f119546b5b1f3cdf93e75aa49c";
const PUSH_DELIVERY = "faf79b0a-168c-5893-a7a3-866962cff368";

const sha = (n: number) => n.toString(16).padStart(40, "a");

/** The branch-created fixture, for another branch. */
const named = (ref: string) => (body: Json) => {
  body.ref = ref;
};

const branch = async (name: string) => {
  const [row] =
    await world.owner`select * from branches where repository_id = ${world.repoA} and name = ${name}`;
  return row;
};
const commits = () =>
  world.owner`select sha, message, author_name, author_email, branch, changed_files, committed_at
    from commits where repository_id = ${world.repoA} order by committed_at`;

type Json = Record<string, unknown>;

/** A push of `commits` to `ref`, from `before` to `after`, built on the push fixture. */
const pushTo =
  (ref: string, before: string, after: string, list: { id: string; modified?: string[] }[] = []) =>
  (body: Json) => {
    const template = (body.commits as Json[])[0] as Json;
    body.ref = ref;
    body.before = before;
    body.after = after;
    body.commits = list.map((c, i) => ({
      ...template,
      id: c.id,
      message: `Commit ${i + 1}`,
      timestamp: `2026-12-05T10:0${i}:00Z`,
      added: [],
      removed: [],
      modified: c.modified ?? [],
    }));
    body.head_commit = list.length > 0 ? { ...template, id: after, timestamp: "2026-12-05T10:09:00Z" } : null;
  };

describe("push (FR-4.4)", () => {
  it("branch created, then pushed: the branch head and both commits with their changed files", async () => {
    await world.send("create.branch");
    await world.send("push", { delivery: PUSH_DELIVERY });
    const outcomes = await world.drain();
    expect(outcomes.map((o) => [o.event.eventType, o.result])).toEqual([
      ["git.branch_created", "applied"],
      ["git.push", "applied"],
      ["git.commit_created", "applied"],
      ["git.commit_created", "applied"],
    ]);

    expect(await branch(BRANCH)).toMatchObject({ head_sha: SECOND, deleted_at: null });
    const stored = await commits();
    expect(stored.map((c) => [c.sha, c.branch, c.changed_files])).toEqual([
      [FIRST, BRANCH, ["src/index.ts"]],
      [SECOND, BRANCH, ["src/audit-export.ts"]],
    ]);
    expect(stored[0]?.message).toContain("TASK-3");
    expect(stored[0]?.author_name).toBeTruthy();
    expect(stored[0]?.committed_at.toISOString()).toBe("2026-12-01T10:05:00.000Z");
  });

  it("a redelivery is stored once; the same commits in another delivery are not stored again", async () => {
    expect(await world.send("push", { delivery: PUSH_DELIVERY })).toMatchObject({ stored: 0, duplicates: 3 });
    // GitHub sends the same commits again with a new delivery id, e.g. when they reach a second branch.
    expect(await world.send("push")).toMatchObject({ stored: 3, duplicates: 0 });
    const outcomes = await world.drain();
    expect(outcomes).toHaveLength(3);
    expect(outcomes.every((o) => o.result === "applied")).toBe(true);
    expect(await commits()).toHaveLength(2);
    expect(await branch(BRANCH)).toMatchObject({ head_sha: SECOND });
  });
});

describe("incremental sync (T-053, FR-3.16)", () => {
  it("a push to the default branch touching BACKLOG.md queues an incremental sync and stores the commit", async () => {
    const after = sha(1);
    await world.send("push", {
      edit: pushTo("refs/heads/main", SECOND, after, [{ id: after, modified: ["BACKLOG.md"] }]),
    });
    const [integration] =
      await world.owner`select id from repository_integrations where repository_id = ${world.repoA}`;
    expect(world.syncJobs).toEqual([
      expect.objectContaining({
        id: `incremental-${integration?.id}-${after}`,
        data: expect.objectContaining({ kind: "incremental", integration_id: integration?.id }),
      }),
    ]);
    await world.drain();
    expect(await branch("main")).toMatchObject({ head_sha: after });
    expect((await commits()).find((c) => c.sha === after)?.changed_files).toEqual(["BACKLOG.md"]);
  });

  it("a push to another branch queues no sync", async () => {
    const queued = world.syncJobs.length;
    await world.send("push", { edit: pushTo(`refs/heads/${BRANCH}`, SECOND, sha(2), [{ id: sha(2) }]) });
    await world.drain();
    expect(world.syncJobs).toHaveLength(queued);
  });
});

describe("branch head order (OQ-141)", () => {
  it("a push delivered after the one that followed it does not move the head back", async () => {
    const [a, b, c] = [sha(10), sha(11), sha(12)];
    await world.send("create.branch", { edit: named("feature/order") });
    await world.send("push", { edit: pushTo("refs/heads/feature/order", a, b, [{ id: b }]) });
    await world.drain();
    // The branch moves on to c; then the a → b push arrives again, late, under a new delivery id.
    await world.send("push", { edit: pushTo("refs/heads/feature/order", b, c, [{ id: c }]) });
    await world.drain();
    await world.send("push", { edit: pushTo("refs/heads/feature/order", a, b, [{ id: b }]) });
    const outcomes = await world.drain();
    expect(outcomes.find((o) => o.event.eventType === "git.push")).toMatchObject({
      result: "skipped",
      reason: "superseded",
    });
    expect(await branch("feature/order")).toMatchObject({ head_sha: c });
  });

  it("a forced push moves the head wherever it points", async () => {
    await world.send("push", {
      edit: (body) => {
        pushTo("refs/heads/feature/order", sha(99), sha(10), [])(body);
        body.forced = true;
      },
    });
    await world.drain();
    expect(await branch("feature/order")).toMatchObject({ head_sha: sha(10) });
  });

  it("a push to all zeros marks the branch deleted, keeping the row; creating it again brings it back", async () => {
    await world.send("push", { edit: pushTo("refs/heads/feature/order", sha(10), "0".repeat(40)) });
    await world.drain();
    const deleted = await branch("feature/order");
    expect(deleted?.deleted_at).toBeInstanceOf(Date);
    expect(deleted?.head_sha).toBe(sha(10));

    await world.send("create.branch", { edit: named("feature/order") });
    await world.drain();
    expect(await branch("feature/order")).toMatchObject({ deleted_at: null });
  });
});
