// Structured reports (T-087, FR-12.3, FR-12.4, FR-11.6; OQ-029, OQ-179 – OQ-182) against real PostgreSQL. From seed
// records of one project, a pass at 08:30 in the organization's time zone (Asia/Kolkata) makes the five daily
// reports on the previous local day, the weekly project summary on the previous week and the five generated
// documents, each a `generated` document of the project; a pass repeated in the period writes nothing; the next day
// makes the next daily reports and refreshes the generated documents in place. An archived project gets nothing;
// another organization's records never reach a report. The pass runs with every LLM variable unset and every
// outbound connection refused (FR-12.4, NFR-3); the static half is the `no-llm-in-reports` rule (no-llm.test.ts).
import { randomUUID } from "node:crypto";
import net from "node:net";
import { createDatabase, createSql } from "@pip/db";
import { REPORT_GENERATOR, runReports } from "@pip/worker/jobs/reports";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = createSql(TEST_OWNER_URL);
const appSql = createSql(TEST_APP_URL);
const { db } = createDatabase(appSql);

const LLM_ENV =
  /^(ANTHROPIC|CLAUDE|OPENAI|AZURE_OPENAI|GEMINI|GOOGLE_GENAI|GOOGLE_API|MISTRAL|COHERE|OLLAMA|LLM)/i;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);
const refused: string[] = [];
const savedEnv: Record<string, string> = {};
const realConnect = net.Socket.prototype.connect;
const realFetch = globalThis.fetch;

const org = randomUUID();
const other = randomUUID();
const user = randomUUID();
const project = randomUUID();
const archived = randomUUID();
const otherProject = randomUUID();
const repo = randomUUID();
const otherRepo = randomUUID();
const m1 = randomUUID();
const m2 = randomUUID();
const tDone = randomUUID();
const tBlocked = randomUUID();
const tOverdue = randomUUID();
const tNew = randomUUID();
const tBug = randomUUID();
const req = randomUUID();
const cr1 = randomUUID();
const cr2 = randomUUID();
const release = randomUUID();

const sha = (c: string) => c.repeat(40);
const C_DAY = sha("a"); // committed on the reported day
const C_WEEK = sha("b"); // committed in the reported week
const C_OLD = sha("c"); // before both
const C_OTHER = sha("d"); // another organization's

// Asia/Kolkata is UTC+05:30. 03:00Z on 2026-12-30 is 08:30 local: the day reported is 2026-12-29, i.e.
// [2026-12-28T18:30Z, 2026-12-29T18:30Z); the week is 2026-12-21 – 2026-12-27, i.e. [2026-12-20T18:30Z, 2026-12-27T18:30Z).
const NOW = new Date("2026-12-30T03:00:00Z");
const NEXT_DAY = new Date("2026-12-31T03:00:00Z");
const IN_DAY = "2026-12-29T10:00:00Z";
const IN_WEEK = "2026-12-24T10:00:00Z";
const OLD = "2026-12-01T10:00:00Z";

function guardNetwork(): void {
  for (const key of Object.keys(process.env)) {
    if (!LLM_ENV.test(key)) continue;
    savedEnv[key] = process.env[key] as string;
    delete process.env[key];
  }
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const first = args[0] as { host?: string; path?: string } | number | string;
    const host = typeof first === "object" && first !== null ? first.host : (args[1] as string | undefined);
    const local = typeof first === "object" && first?.path !== undefined;
    if (!local && !LOOPBACK.has(host ?? "localhost")) {
      refused.push(`socket ${host}`);
      throw new Error(`outbound connection to ${host} refused by the no-LLM guard`);
    }
    return (realConnect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    refused.push(`fetch ${String(input instanceof Request ? input.url : input)}`);
    throw new Error("fetch refused by the no-LLM guard");
  }) as typeof fetch;
}

function restore(): void {
  net.Socket.prototype.connect = realConnect;
  globalThis.fetch = realFetch;
  Object.assign(process.env, savedEnv);
}

const run = (now: Date) => runReports(db, { now, log: () => {}, organizationIds: [org, other] });

interface Doc {
  external_id: string;
  title: string;
  type: string;
  origin: string;
  visibility: string;
  generator: string;
  content: string;
  metadata: Record<string, unknown>;
  version: number;
  organization_id: string;
}

async function docs(projectId: string): Promise<Map<string, Doc>> {
  const rows = await owner<
    Doc[]
  >`select external_id, title, type, origin, visibility, generator, content, metadata,
      version, organization_id from documents where project_id = ${projectId} order by external_id`;
  return new Map(rows.map((r) => [r.external_id, r]));
}

async function versionCount(): Promise<number> {
  const [row] = await owner<{ n: number }[]>`select count(*)::int as n from document_versions
    where organization_id in (${org}, ${other})`;
  return row?.n ?? 0;
}

const content = (all: Map<string, Doc>, key: string) => {
  const doc = all.get(key);
  expect(doc, key).toBeDefined();
  return (doc as Doc).content;
};

beforeAll(async () => {
  await owner`insert into users (id, email, name) values (${user}, ${`reports-${user}@example.test`}, 'Rita Reporter')`;
  await owner`insert into organizations (id, name, slug, settings)
    values (${org}, 'Reports', ${`reports-${org}`}, ${owner.json({ time_zone: "Asia/Kolkata" })})`;
  await owner`insert into organizations (id, name, slug) values (${other}, 'Other', ${`reports-${other}`})`;
  await owner`insert into projects (id, organization_id, name, description, status, start_date, target_date) values
    (${project}, ${org}, 'Checkout', 'The checkout rebuild.', 'active', '2026-11-01', '2027-03-31'),
    (${archived}, ${org}, 'Old site', null, 'archived', null, null)`;
  await owner`insert into projects (id, organization_id, name, status) values (${otherProject}, ${other}, 'Secret', 'active')`;
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch, integration_status)
    values (${repo}, ${org}, ${project}, 'github', 'acme/checkout', 'https://github.com/acme/checkout', 'main', 'active')`;
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
    values (${otherRepo}, ${other}, ${otherProject}, 'github', 'other/secret', 'https://github.com/other/secret', 'main')`;

  await owner`insert into milestones (id, organization_id, project_id, name, status, target_date, position) values
    (${m1}, ${org}, ${project}, 'Beta', 'active', '2026-12-20', 1),
    (${m2}, ${org}, ${project}, 'Launch', 'planned', '2027-03-31', 2)`;
  await owner`insert into tasks (id, organization_id, project_id, external_id, title, status, priority, milestone_id, due_date, created_at) values
    (${tDone}, ${org}, ${project}, 'TASK-1', 'Payment form', 'done', 'high', ${m1}, null, ${OLD}),
    (${tBlocked}, ${org}, ${project}, 'TASK-2', 'Card vault', 'blocked', null, ${m1}, null, ${OLD}),
    (${tOverdue}, ${org}, ${project}, 'TASK-3', 'Receipt email', 'in_progress', null, ${m2}, '2026-12-01', ${OLD}),
    (${tNew}, ${org}, ${project}, 'TASK-4', 'Coupon field', 'todo', null, null, null, ${IN_DAY}),
    (${tBug}, ${org}, ${project}, 'TASK-5', 'Fix declined card message', 'todo', null, null, null, ${IN_DAY})`;
  await owner`insert into task_versions (organization_id, project_id, task_id, version, status, changed_fields, snapshot, via, created_at) values
    (${org}, ${project}, ${tDone}, 1, 'todo', '{title,status}', '{}', 'user', ${OLD}),
    (${org}, ${project}, ${tDone}, 2, 'done', '{status}', '{}', 'user', ${IN_DAY}),
    (${org}, ${project}, ${tBlocked}, 1, 'todo', '{title,status}', '{}', 'user', ${OLD}),
    (${org}, ${project}, ${tBlocked}, 2, 'blocked', '{status}', '{}', 'user', ${IN_WEEK})`;

  await owner`insert into commits (organization_id, project_id, repository_id, sha, message, author_name, committed_at) values
    (${org}, ${project}, ${repo}, ${C_DAY}, ${"Add payment form\n\nLong body."}, 'Dev One', ${IN_DAY}),
    (${org}, ${project}, ${repo}, ${C_WEEK}, 'Vault client', 'Dev Two', ${IN_WEEK}),
    (${org}, ${project}, ${repo}, ${C_OLD}, 'Initial commit', 'Dev One', ${OLD})`;
  await owner`insert into commits (organization_id, project_id, repository_id, sha, message, author_name, committed_at)
    values (${other}, ${otherProject}, ${otherRepo}, ${C_OTHER}, 'Secret thing', 'Spy', ${IN_DAY})`;
  await owner`insert into pull_requests (organization_id, project_id, repository_id, number, title, head_branch, base_branch, status, merged_at, url, created_at) values
    (${org}, ${project}, ${repo}, 1, 'Payment form', 'feat/pay', 'main', 'merged', ${IN_DAY}, 'https://github.com/acme/checkout/pull/1', ${IN_WEEK}),
    (${org}, ${project}, ${repo}, 2, 'Card vault', 'feat/vault', 'main', 'open', null, 'https://github.com/acme/checkout/pull/2', ${IN_DAY})`;
  await owner`insert into releases (id, organization_id, project_id, repository_id, tag, name, published_at)
    values (${release}, ${org}, ${project}, ${repo}, 'v0.9.0', 'Beta', ${IN_WEEK})`;
  await owner`insert into release_commits (organization_id, project_id, repository_id, release_id, sha)
    values (${org}, ${project}, ${repo}, ${release}, ${C_WEEK})`;

  await owner`insert into requirements (id, organization_id, project_id, code, title, status, version, approval_status, created_at)
    values (${req}, ${org}, ${project}, 'REQ-1', 'Pay by card', 'approved', 2, 'pending', ${OLD})`;
  await owner`insert into change_requests (id, organization_id, project_id, code, requirement_id, title, status, created_at, updated_at) values
    (${cr1}, ${org}, ${project}, 'CR-1', ${req}, 'Add 3-D Secure', 'approved', ${OLD}, ${IN_DAY}),
    (${cr2}, ${org}, ${project}, 'CR-2', ${req}, 'Drop Amex', 'submitted', ${OLD}, ${OLD})`;
  await owner`insert into requirement_versions (organization_id, project_id, requirement_id, version, title, description, acceptance_criteria, status, approval_status, change_request_id, created_at) values
    (${org}, ${project}, ${req}, 1, 'Pay by card', '', '', 'approved', 'not_requested', null, ${OLD}),
    (${org}, ${project}, ${req}, 2, 'Pay by card with 3-D Secure', '', '', 'approved', 'pending', ${cr1}, ${IN_DAY})`;
  await owner`insert into approvals (organization_id, project_id, entity_type, entity_id, entity_version, approval_type, status, created_at) values
    (${org}, ${project}, 'requirement', ${req}, 2, 'client', 'pending', '2026-12-25T10:00:00Z'),
    (${org}, ${project}, 'change_request', ${cr2}, null, 'internal', 'pending', ${OLD})`;
  await owner`insert into approvals (organization_id, project_id, entity_type, entity_id, approval_type, status, approver_id, decided_at, created_at)
    values (${org}, ${project}, 'change_request', ${cr1}, 'internal', 'approved', ${user}, ${IN_DAY}, ${OLD})`;
  await owner`insert into qa_results (organization_id, project_id, task_id, requirement_id, title, test_status, result, tested_at, bug_task_id) values
    (${org}, ${project}, ${tDone}, ${req}, 'Declined card shows message', 'completed', 'failed', ${IN_DAY}, ${tBug}),
    (${org}, ${project}, ${tDone}, null, 'Happy path payment', 'completed', 'passed', ${IN_DAY}, null),
    (${org}, ${project}, null, ${req}, 'Amex payment', 'planned', null, null, null)`;
  await owner`insert into technical_decisions (organization_id, project_id, title, decision, origin, author_id)
    values (${org}, ${project}, 'Use Stripe Elements', 'Card data never touches our servers.', 'platform', ${user})`;

  guardNetwork();
});

afterAll(async () => {
  restore();
  for (const table of [
    "document_versions",
    "documents",
    "technical_decisions",
    "qa_results",
    "approvals",
    "requirement_versions",
    "change_requests",
    "requirements",
    "release_commits",
    "releases",
    "pull_requests",
    "commits",
    "task_versions",
    "tasks",
    "milestones",
    "repositories",
    "projects",
  ]) {
    await owner`delete from ${owner(table)} where organization_id in (${org}, ${other})`;
  }
  await owner`delete from organizations where id in (${org}, ${other})`;
  await owner`delete from users where id = ${user}`;
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

describe("structured reports (FR-12.3, FR-11.6)", () => {
  let first: Map<string, Doc>;

  it("makes each report and generated document once due at 08:00 local", async () => {
    const result = await run(NOW);
    // Two projects are not archived: Checkout, and the other organization's Secret; 11 documents each.
    expect(result).toMatchObject({ organizations: 2, projects: 2, created: 22, updated: 0, failed: [] });
    first = await docs(project);
    expect([...first.keys()]).toEqual([
      "generated:current_development_state",
      "generated:project_overview",
      "generated:release_notes",
      "generated:repository_overview",
      "generated:technical_summary",
      "report:daily_development_summary:2026-12-29",
      "report:milestone_report:2026-12-29",
      "report:outstanding_approval_report:2026-12-29",
      "report:qa_status_report:2026-12-29",
      "report:requirement_change_report:2026-12-29",
      "report:weekly_project_summary:2026-12-21",
    ]);
    for (const doc of first.values()) {
      expect(doc).toMatchObject({
        origin: "generated",
        generator: REPORT_GENERATOR,
        visibility: "project",
        version: 1,
        organization_id: org,
      });
      expect(doc.content).toContain("Checkout");
    }
  });

  it("stores reports as `custom` with their period, generated documents under their category (OQ-181)", () => {
    expect(first.get("report:daily_development_summary:2026-12-29")).toMatchObject({
      title: "Daily development summary 2026-12-29",
      type: "custom",
      metadata: {
        report_type: "daily_development_summary",
        period_start: "2026-12-29",
        period_end: "2026-12-29",
        time_zone: "Asia/Kolkata",
        from: "2026-12-28T18:30:00.000Z",
        to: "2026-12-29T18:30:00.000Z",
      },
    });
    expect(first.get("report:weekly_project_summary:2026-12-21")).toMatchObject({
      title: "Weekly project summary week of 2026-12-21",
      type: "custom",
      metadata: { period_start: "2026-12-21", period_end: "2026-12-27", from: "2026-12-20T18:30:00.000Z" },
    });
    const types = Object.fromEntries(
      [...first.values()]
        .filter((d) => d.external_id.startsWith("generated:"))
        .map((d) => [d.external_id, d.type]),
    );
    expect(types).toEqual({
      "generated:current_development_state": "development_notes",
      "generated:project_overview": "overview",
      "generated:release_notes": "release_notes",
      "generated:repository_overview": "overview",
      "generated:technical_summary": "technical_decision",
    });
  });

  it("daily development summary: the day's tasks, commits and pull requests only", () => {
    const text = content(first, "report:daily_development_summary:2026-12-29");
    expect(text).toContain("Period: 2026-12-29 (Asia/Kolkata)");
    expect(text).toContain("Created: 2 · Status changes: 1 · Completed: 1");
    expect(text).toContain("TASK-1 Payment form → done (2026-12-29 15:30)");
    expect(text).toContain("TASK-2 Card vault"); // blocked now
    expect(text).toContain("Commits: 1 · Pull requests opened: 1 · merged: 1 · open now: 1");
    expect(text).toContain("`aaaaaaa` Add payment form (Dev One)");
    expect(text).not.toContain("Long body");
    expect(text).not.toContain("Vault client");
    expect(text).toContain("#1 Payment form (merged)");
  });

  it("weekly project summary: the week's activity, milestones, requirements, QA and releases", () => {
    const text = content(first, "report:weekly_project_summary:2026-12-21");
    expect(text).toContain("Period: 2026-12-21 to 2026-12-27 (Asia/Kolkata)");
    expect(text).toContain("TASK-2 Card vault → blocked");
    expect(text).toContain("`bbbbbbb` Vault client (Dev Two)");
    expect(text).not.toContain("Add payment form");
    expect(text).toContain("| Beta | active | 2026-12-20 (late) | 1 / 2 | 50 % |");
    expect(text).toContain("- v0.9.0 Beta (2026-12-24)");
  });

  it("milestone report: progress per milestone and what is overdue", () => {
    const text = content(first, "report:milestone_report:2026-12-29");
    expect(text).toContain("As of 2026-12-30. Open tasks: 4 · Overdue: 1");
    expect(text).toContain("| Beta | active | 2026-12-20 (late) | 1 / 2 | 50 % |");
    expect(text).toContain("| Launch | planned | 2027-03-31 | 0 / 1 | 0 % |");
    expect(text).toContain("TASK-3 Receipt email, due 2026-12-01");
  });

  it("requirement change report: new versions and the change requests that moved", () => {
    const text = content(first, "report:requirement_change_report:2026-12-29");
    expect(text).toContain("Requirements by status: approved: 1");
    expect(text).toContain("| REQ-1 Pay by card with 3-D Secure | 2 | approved | pending | CR-1 |");
    expect(text).not.toContain("| REQ-1 Pay by card | 1 |");
    expect(text).toContain("| CR-1 Add 3-D Secure | approved | REQ-1 |");
    expect(text).not.toContain("CR-2");
  });

  it("outstanding approval report: every pending approval and how long it has waited", () => {
    const text = content(first, "report:outstanding_approval_report:2026-12-29");
    expect(text).toContain("As of 2026-12-30. Pending: 2");
    expect(text).toContain("| CR-2 Drop Amex | change request | internal | - | 2026-12-01 | 29 |");
    expect(text).toContain("| REQ-1 Pay by card | requirement | client | 2 | 2026-12-25 | 5 |");
    expect(text).not.toContain("Add 3-D Secure");
  });

  it("QA status report: all results, the day's tests and failures still open", () => {
    const text = content(first, "report:qa_status_report:2026-12-29");
    expect(text).toContain("All results: passed: 1 · failed: 1 · planned: 1");
    expect(text).toContain("Happy path payment: passed (Payment form), 2026-12-29 15:30");
    expect(text).toContain(
      "Declined card shows message: failed (REQ-1, Payment form), 2026-12-29 15:30; bug: Fix declined card message",
    );
  });

  it("generated documents: overview, repositories, current state, release notes, technical summary", () => {
    const overview = content(first, "generated:project_overview");
    expect(overview).toContain("The checkout rebuild.");
    expect(overview).toContain("- Start: 2026-11-01 · Target: 2027-03-31");
    expect(overview).toContain("- Tasks: 5 (todo: 2 · in progress: 1 · blocked: 1 · done: 1)");
    expect(content(first, "generated:repository_overview")).toContain(
      "| https://github.com/acme/checkout | github | main | active | 3 | 1 | 2026-12-29 |",
    );
    const state = content(first, "generated:current_development_state");
    expect(state).toContain("Open pull requests: 1 · Approvals pending: 2 · Open QA failures: 1");
    expect(state).toContain("TASK-3 Receipt email, due 2026-12-01");
    const notes = content(first, "generated:release_notes");
    expect(notes).toContain("## v0.9.0 Beta (2026-12-24)");
    expect(notes).toContain("`bbbbbbb` Vault client");
    const technical = content(first, "generated:technical_summary");
    expect(technical).toContain("## Use Stripe Elements");
    expect(technical).toContain("Card data never touches our servers.");
  });

  it("keeps each organization's records in its own reports, and skips an archived project (OQ-182)", async () => {
    expect((await docs(archived)).size).toBe(0);
    const theirs = await docs(otherProject);
    expect(theirs.size).toBe(11);
    for (const doc of theirs.values()) expect(doc.organization_id).toBe(other);
    // The other organization has no time zone: UTC, so 03:00Z is before 08:00 and its day is 2026-12-28.
    expect(theirs.has("report:daily_development_summary:2026-12-28")).toBe(true);
    for (const doc of first.values()) expect(doc.content).not.toContain("Secret");
    expect(content(theirs, "report:daily_development_summary:2026-12-28")).not.toContain("Payment form");
  });

  it("a pass repeated in the period writes nothing", async () => {
    const before = await versionCount();
    // 07:30Z: 13:00 in Kolkata, and still before 08:00 in the other organization (UTC).
    const result = await run(new Date("2026-12-30T07:30:00Z"));
    expect(result).toMatchObject({ created: 0, updated: 0, failed: [] });
    const after = await versionCount();
    expect(after).toBe(before);
  });

  it("the next day makes the next daily reports and versions a generated document that changed", async () => {
    await owner`update tasks set status = 'done' where id = ${tBlocked}`;
    await owner`insert into task_versions (organization_id, project_id, task_id, version, status, changed_fields, snapshot, via, created_at)
      values (${org}, ${project}, ${tBlocked}, 3, 'done', '{status}', '{}', 'user', '2026-12-30T10:00:00Z')`;
    await run(NEXT_DAY);
    const next = await docs(project);
    expect(next.size).toBe(16);
    expect(content(next, "report:daily_development_summary:2026-12-30")).toContain(
      "TASK-2 Card vault → done (2026-12-30 15:30)",
    );
    expect(next.has("report:weekly_project_summary:2026-12-28")).toBe(false);
    expect(next.get("report:daily_development_summary:2026-12-29")?.version).toBe(1);
    const state = next.get("generated:current_development_state") as Doc;
    expect(state.version).toBe(2);
    expect(state.content).not.toContain("Card vault");
    expect(next.get("generated:technical_summary")?.version).toBe(1);
    const versions =
      await owner`select v.version from document_versions v join documents d on d.id = v.document_id
      where d.external_id = 'generated:current_development_state' and d.project_id = ${project}`;
    expect(versions).toHaveLength(2);
  });

  it("a report a person deleted is not made again", async () => {
    await owner`update documents set deleted_at = now()
      where project_id = ${project} and external_id = 'report:qa_status_report:2026-12-30'`;
    const result = await run(new Date("2026-12-31T04:00:00Z"));
    expect(result).toMatchObject({ created: 0, failed: [] });
  });

  it("makes no outbound connection and needs no LLM configuration (FR-12.4, NFR-3)", () => {
    expect(refused).toEqual([]);
    expect(Object.keys(process.env).filter((k) => LLM_ENV.test(k))).toEqual([]);
  });
});
