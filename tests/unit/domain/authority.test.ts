// Authority and conflict resolution (T-016): BR-002 – BR-006, OQ-086 – OQ-090.
import * as db from "@pip/db";
import {
  AuthorityConfigError,
  type ChangeInput,
  type CurrentRecord,
  compareOrder,
  DECISION_REASONS,
  DEFAULT_AUTHORITY,
  ENTITY_TYPES,
  type IncomingSource,
  isDerived,
  isOwner,
  ownerOf,
  resolveChange,
  SOURCE_TYPES,
  type SourceRef,
  SYNC_RESULTS,
  withOverrides,
} from "@pip/domain";
import { describe, expect, it } from "vitest";

const MARKDOWN: SourceRef = { type: "repository_adapter", name: "markdown-adapter", integrationId: "int-1" };
const OTHER_MARKDOWN: SourceRef = {
  type: "repository_adapter",
  name: "markdown-adapter",
  integrationId: "int-2",
};
const GITHUB: SourceRef = { type: "git_provider", name: "github", integrationId: "int-gh" };
const PLATFORM: SourceRef = { type: "platform", name: "platform" };
const MANUAL: SourceRef = { type: "manual", name: "pm-script" };
const AGENT: IncomingSource = { type: "agent", name: "claude-code", integrationId: "int-agent" };
const CLI: SourceRef = { type: "cli", name: "claude-code-hooks", integrationId: "int-cli" };

const T0 = "2026-12-01T10:00:00Z";
const T1 = "2026-12-01T11:00:00Z";
const T2 = "2026-12-01T12:00:00Z";

/** A Markdown task with status `todo`, last set at `T1` with sequence 5. */
const markdownTask = (over: Partial<CurrentRecord> = {}): CurrentRecord => ({
  origin: MARKDOWN,
  fields: {
    title: { value: "Login page", order: { sequence: 5, occurredAt: T1 } },
    status: { value: "todo", order: { sequence: 5, occurredAt: T1 } },
    labels: { value: ["ui", "auth"], order: { sequence: 5, occurredAt: T1 } },
    due_date: { value: null, order: null },
  },
  ...over,
});

const change = (over: Partial<ChangeInput>): ChangeInput => ({
  entityType: "task",
  source: MARKDOWN,
  order: { sequence: 6, occurredAt: T2 },
  changes: { status: "in_progress" },
  current: markdownTask(),
  ...over,
});

describe("authority table (BR-002, BR-004)", () => {
  it("has a rule for every envelope entity type", () => {
    for (const entity of ENTITY_TYPES) expect(DEFAULT_AUTHORITY[entity], entity).toBeDefined();
  });

  it.each([
    ["task", "status", "origin"],
    ["task", "title", "origin"],
    ["task", "due_date", "platform"],
    ["task", "milestone_id", "platform"],
    ["document", "content", "origin"],
    ["document", "visibility", "platform"],
    ["requirement", "scope", "platform"],
    ["decision", "decision", "origin"],
    ["pull_request", "status", "git_provider"],
    ["commit", "message", "git_provider"],
    ["branch", "name", "git_provider"],
    ["release", "tag", "git_provider"],
    ["qa_result", "result", "platform"],
    ["approval", "status", "platform"],
    ["note", "body", "origin"],
  ] as const)("%s.%s is owned by %s", (entity, field, owner) => {
    expect(ownerOf(entity, field)).toBe(owner);
  });

  it("never names a derived source as owner (BR-003)", () => {
    for (const rule of Object.values(DEFAULT_AUTHORITY)) {
      expect(rule?.default).not.toBe("agent");
      for (const owner of Object.values(rule?.fields ?? {})) expect(owner).not.toBe("agent");
    }
  });

  it("returns null for an entity with no rule", () => {
    expect(ownerOf("task", "status", {})).toBeNull();
  });

  it("uses the same source types and sync results as the database", () => {
    expect(SOURCE_TYPES).toEqual(db.EVENT_SOURCE_TYPES);
    expect(SYNC_RESULTS).toEqual(db.SYNC_RESULTS);
  });

  it("maps every reason onto a sync result", () => {
    for (const outcome of Object.values(DECISION_REASONS)) expect(SYNC_RESULTS).toContain(outcome);
  });
});

describe("withOverrides (OQ-090)", () => {
  it("returns the table unchanged without overrides", () => {
    expect(withOverrides(DEFAULT_AUTHORITY, undefined)).toBe(DEFAULT_AUTHORITY);
    expect(withOverrides(DEFAULT_AUTHORITY, null)).toBe(DEFAULT_AUTHORITY);
  });

  it("overrides one field and keeps the rest of the entity", () => {
    const table = withOverrides(DEFAULT_AUTHORITY, { task: { fields: { status: "platform" } } });
    expect(ownerOf("task", "status", table)).toBe("platform");
    expect(ownerOf("task", "title", table)).toBe("origin");
    expect(ownerOf("task", "due_date", table)).toBe("platform");
    expect(ownerOf("document", "content", table)).toBe("origin");
  });

  it("overrides an entity's default owner", () => {
    const table = withOverrides(DEFAULT_AUTHORITY, { requirement: { default: "external_service" } });
    expect(ownerOf("requirement", "title", table)).toBe("external_service");
  });

  it("does not change the table it was given", () => {
    withOverrides(DEFAULT_AUTHORITY, { task: { fields: { status: "platform" } } });
    expect(ownerOf("task", "status")).toBe("origin");
  });

  it("changes what the resolver decides", () => {
    const table = withOverrides(DEFAULT_AUTHORITY, { task: { fields: { status: "platform" } } });
    const fromAdapter = resolveChange(change({ table }));
    expect(fromAdapter.decisions[0]).toMatchObject({
      outcome: "conflict",
      reason: "not_owner",
      owner: "platform",
    });
    const fromPlatform = resolveChange(change({ table, source: PLATFORM }));
    expect(fromPlatform.result).toBe("applied");
  });

  it.each([
    ["an agent as field owner", { task: { fields: { status: "agent" } } }, /derived source/],
    ["an agent as default owner", { decision: { default: "agent" } }, /derived source/],
    ["an unknown owner", { task: { fields: { status: "jira" } } }, /unknown owner/],
    ["an unknown entity", { epic: { default: "platform" } }, /unknown entity type/],
    ["an unknown key", { task: { owner: "platform" } }, /unknown key/],
    ["a non-object", "platform", /must be an object/],
    ["a non-object entity", { task: "platform" }, /must be an object/],
    ["non-object fields", { task: { fields: ["status"] } }, /fields must be an object/],
  ])("refuses %s", (_name, overrides, message) => {
    expect(() => withOverrides(DEFAULT_AUTHORITY, overrides)).toThrow(AuthorityConfigError);
    expect(() => withOverrides(DEFAULT_AUTHORITY, overrides)).toThrow(message);
  });

  it("refuses an entity without a default owner", () => {
    expect(() => withOverrides({}, { task: { fields: { status: "platform" } } })).toThrow(/no default owner/);
  });
});

describe("compareOrder (BR-005)", () => {
  it.each([
    [
      "sequence wins over an older timestamp",
      { sequence: 7, occurredAt: T0 },
      { sequence: 6, occurredAt: T2 },
      1,
    ],
    [
      "sequence wins over a newer timestamp",
      { sequence: 5, occurredAt: T2 },
      { sequence: 6, occurredAt: T0 },
      -1,
    ],
    ["equal sequences are equal", { sequence: 6, occurredAt: T2 }, { sequence: 6, occurredAt: T0 }, 0],
    ["timestamps when one has no sequence", { sequence: 1, occurredAt: T2 }, { occurredAt: T1 }, 1],
    ["timestamps when neither has a sequence", { occurredAt: T0 }, { sequence: null, occurredAt: T1 }, -1],
    ["equal timestamps are equal", { occurredAt: T1 }, { occurredAt: "2026-12-01T12:00:00+01:00" }, 0],
  ])("%s", (_name, a, b, expected) => {
    expect(compareOrder(a, b)).toBe(expected);
  });
});

describe("ownership", () => {
  it("matches an origin by integration, not by name", () => {
    expect(isOwner("origin", MARKDOWN, MARKDOWN)).toBe(true);
    expect(isOwner("origin", OTHER_MARKDOWN, MARKDOWN)).toBe(false);
    expect(isOwner("origin", PLATFORM, { type: "platform", name: "platform" })).toBe(true);
    expect(isOwner("origin", { ...MANUAL, name: "other" }, MANUAL)).toBe(false);
  });

  it("matches a source-type rule by type", () => {
    expect(isOwner("git_provider", GITHUB, MARKDOWN)).toBe(true);
    expect(isOwner("git_provider", MARKDOWN, MARKDOWN)).toBe(false);
  });

  it("treats agents and agent-generated changes as derived (OQ-088)", () => {
    expect(isDerived(AGENT)).toBe(true);
    expect(isDerived({ ...CLI, agentGenerated: true })).toBe(true);
    expect(isDerived(CLI)).toBe(false);
    expect(isDerived(MARKDOWN)).toBe(false);
  });
});

describe("resolveChange", () => {
  it("applies a newer change from the owning source", () => {
    const r = resolveChange(change({}));
    expect(r).toEqual({
      result: "applied",
      reason: null,
      decisions: [
        {
          field: "status",
          outcome: "applied",
          reason: "authoritative",
          owner: "origin",
          incoming: "in_progress",
          current: "todo",
        },
      ],
      apply: { status: "in_progress" },
    });
  });

  it("orders by sequence before occurred_at: a higher sequence with an older timestamp applies", () => {
    const r = resolveChange(change({ order: { sequence: 6, occurredAt: T0 } }));
    expect(r.decisions[0]?.reason).toBe("authoritative");
  });

  it("skips a change with a lower sequence as stale, even with a newer timestamp", () => {
    const r = resolveChange(change({ order: { sequence: 4, occurredAt: T2 } }));
    expect(r).toMatchObject({ result: "skipped", reason: "stale", apply: {} });
    expect(r.decisions[0]).toMatchObject({ outcome: "skipped", reason: "stale", current: "todo" });
  });

  it("falls back to occurred_at when the change has no sequence", () => {
    expect(resolveChange(change({ order: { occurredAt: T2 } })).result).toBe("applied");
    expect(resolveChange(change({ order: { occurredAt: T0 } })).reason).toBe("stale");
  });

  it("flags the owning source at the same position with a different value", () => {
    const r = resolveChange(change({ order: { sequence: 5, occurredAt: T1 } }));
    expect(r).toMatchObject({ result: "conflict", reason: "same_order" });
  });

  it("applies the owner's change to a field with no recorded order", () => {
    const r = resolveChange(change({ source: PLATFORM, changes: { due_date: "2027-01-15" } }));
    expect(r.decisions[0]).toMatchObject({ outcome: "applied", reason: "authoritative", owner: "platform" });
  });

  it("skips an unchanged value whoever sends it", () => {
    expect(resolveChange(change({ changes: { status: "todo" } })).reason).toBe("unchanged");
    expect(resolveChange(change({ source: MANUAL, changes: { status: "todo" } })).reason).toBe("unchanged");
    expect(resolveChange(change({ changes: { labels: ["ui", "auth"] } })).reason).toBe("unchanged");
  });

  it("compares structured values by content", () => {
    const current = markdownTask({
      fields: { relationships: { value: { requirement_ids: ["R-1"], parent_task_id: null } } },
    });
    const same = resolveChange(
      change({ current, changes: { relationships: { parent_task_id: null, requirement_ids: ["R-1"] } } }),
    );
    expect(same.reason).toBe("unchanged");
    const other = resolveChange(
      change({
        current,
        changes: { relationships: { parent_task_id: null, requirement_ids: ["R-1", "R-2"] } },
      }),
    );
    expect(other.result).toBe("applied");
    expect(resolveChange(change({ changes: { labels: ["ui"] } })).result).toBe("applied");
  });

  it("does not judge by timestamp alone: a newer change from a non-owner is a conflict (BR-004, OQ-087)", () => {
    const r = resolveChange(change({ source: MANUAL, order: { occurredAt: "2027-06-01T00:00:00Z" } }));
    expect(r).toMatchObject({ result: "conflict", reason: "not_owner", apply: {} });
    expect(r.decisions[0]).toMatchObject({ owner: "origin", incoming: "in_progress", current: "todo" });
  });

  it("flags another integration's change to this task as a conflict", () => {
    expect(resolveChange(change({ source: OTHER_MARKDOWN })).reason).toBe("not_owner");
  });

  it("flags the adapter overwriting a platform-owned field", () => {
    expect(resolveChange(change({ changes: { due_date: "2027-01-15" } })).reason).toBe("not_owner");
  });

  it("lets the Git provider own pull request status and nobody else (BR-004)", () => {
    const current: CurrentRecord = {
      origin: GITHUB,
      fields: { status: { value: "open", order: { occurredAt: T1 } } },
    };
    const pr = (source: IncomingSource) =>
      resolveChange({
        entityType: "pull_request",
        source,
        order: { occurredAt: T2 },
        changes: { status: "merged" },
        current,
      });
    expect(pr(GITHUB).result).toBe("applied");
    expect(pr(MARKDOWN).reason).toBe("not_owner");
    expect(pr(PLATFORM).reason).toBe("not_owner");
  });

  describe("derived sources (BR-003, OQ-088)", () => {
    it("never overwrite an authoritative field", () => {
      const r = resolveChange(change({ source: AGENT }));
      expect(r).toMatchObject({ result: "skipped", reason: "derived_source", apply: {} });
      expect(r.decisions[0]).toMatchObject({ outcome: "skipped", incoming: "in_progress", current: "todo" });
    });

    it("never overwrite an approved requirement", () => {
      const current: CurrentRecord = {
        origin: PLATFORM,
        fields: { description: { value: "Approved scope", order: { occurredAt: T0 } } },
      };
      const r = resolveChange({
        entityType: "requirement",
        source: AGENT,
        order: { sequence: 99, occurredAt: T2 },
        changes: { description: "AI rewrite" },
        current,
      });
      expect(r).toMatchObject({ result: "skipped", reason: "derived_source", apply: {} });
    });

    it("are refused even when the change is the owner's type but marked agent-generated", () => {
      const r = resolveChange(change({ source: { ...MANUAL, agentGenerated: true } }));
      expect(r.reason).toBe("derived_source");
    });

    it("are refused even when an override would hand them a field", () => {
      expect(() => withOverrides(DEFAULT_AUTHORITY, { task: { fields: { summary: "agent" } } })).toThrow(
        AuthorityConfigError,
      );
    });

    it("may update a record they originated", () => {
      const current: CurrentRecord = {
        origin: AGENT,
        fields: { body: { value: "Started", order: { occurredAt: T1 } } },
      };
      const r = resolveChange({
        entityType: "note",
        source: AGENT,
        order: { occurredAt: T2 },
        changes: { body: "Done" },
        current,
      });
      expect(r.result).toBe("applied");
    });
  });

  it("takes every field from the source that creates the record (OQ-089)", () => {
    const r = resolveChange(
      change({ current: null, changes: { title: "Login page", status: "todo", due_date: "2027-01-15" } }),
    );
    expect(r.result).toBe("applied");
    expect(r.decisions.map((d) => d.reason)).toEqual(["created", "created", "created"]);
    expect(r.apply).toEqual({ title: "Login page", status: "todo", due_date: "2027-01-15" });
  });

  it("flags an entity with no rule as a conflict (OQ-089)", () => {
    const r = resolveChange(change({ table: {} }));
    expect(r).toMatchObject({ result: "conflict", reason: "no_authority" });
    expect(r.decisions[0]?.owner).toBeNull();
  });

  it("skips an event that changes nothing, with a reason", () => {
    expect(resolveChange(change({ changes: {} }))).toEqual({
      result: "skipped",
      reason: "no_changes",
      decisions: [],
      apply: {},
    });
  });

  describe("result records (BR-006, OQ-086)", () => {
    const mixed = () =>
      resolveChange(
        change({
          source: PLATFORM,
          changes: { due_date: "2027-01-15", status: "done", title: "Login page" },
        }),
      );

    it("returns one decision per field, in input order", () => {
      const r = mixed();
      expect(r.decisions.map((d) => [d.field, d.outcome, d.reason])).toEqual([
        ["due_date", "applied", "authoritative"],
        ["status", "conflict", "not_owner"],
        ["title", "skipped", "unchanged"],
      ]);
    });

    it("reports a conflict for the event while still applying the fields that apply", () => {
      const r = mixed();
      expect(r).toMatchObject({ result: "conflict", reason: "not_owner", apply: { due_date: "2027-01-15" } });
    });

    it("reports applied without a reason when nothing conflicts", () => {
      const r = resolveChange(change({ changes: { status: "done", title: "Login page" } }));
      expect(r).toMatchObject({ result: "applied", reason: null, apply: { status: "done" } });
      expect(r.decisions[1]).toMatchObject({ outcome: "skipped", reason: "unchanged" });
    });

    it("reports skipped with the first reason when nothing applies", () => {
      const r = resolveChange(
        change({ order: { sequence: 4, occurredAt: T0 }, changes: { title: "Old", status: "todo" } }),
      );
      expect(r).toMatchObject({ result: "skipped", reason: "stale" });
      expect(r.decisions.map((d) => d.reason)).toEqual(["stale", "unchanged"]);
    });
  });
});
