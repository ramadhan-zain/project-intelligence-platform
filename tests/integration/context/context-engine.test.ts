// The context engine (T-060, FR-7.1–FR-7.4, NFR-5, OQ-140) against real PostgreSQL: each FR-7.3 operation over
// seeded records, every list bounded and saying when it was cut, documents as references unless content is asked
// for (and then within a budget), the FR-7.4 filters, provenance per item, and the caller's grants: a client of a
// share with task visibility only gets tasks, never activity, documents, decisions or requirements.
import { randomUUID } from "node:crypto";
import {
  CONTEXT_LIMITS,
  ContextForbiddenError,
  ContextNotFoundError,
  type ContextScope,
  documentContext,
  projectOverview,
  projectTasks,
  recentActivity,
  relatedRequirements,
  repositoryContext,
  technicalDecisions,
} from "@pip/api/context";
import { createDatabase, getProject, type TenantTransaction, withTenant } from "@pip/db";
import type { Actor } from "@pip/domain";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
const app = createDatabase(postgres(TEST_APP_URL, { max: 2 }));

const org = randomUUID();
const clientOrg = randomUUID();
const project = randomUUID();
const otherProject = randomUUID();
const dev = randomUUID();
const outsider = randomUUID();
const repoApi = randomUUID();
const repoWeb = randomUUID();
const otherRepo = randomUUID();
let integration: string;
const ids: Record<string, string> = {};

const sha = "0".repeat(64);
const LONG = "Lorem ipsum dolor sit amet. ".repeat(800); // ~22 400 characters

const developer: Actor = {
  userId: dev,
  organizations: [{ organizationId: org, role: "member", status: "active" }],
  projects: [{ projectId: project, role: "developer" }],
  shares: [],
};
/** A client of another organization the project is shared with, tasks visible only. */
const client: Actor = {
  userId: outsider,
  organizations: [{ organizationId: clientOrg, role: "member", status: "active" }],
  projects: [],
  shares: [
    { projectId: project, organizationId: clientOrg, permissions: ["task_visibility"], revokedAt: null },
  ],
};

async function as<T>(
  actor: Actor,
  fn: (tx: TenantTransaction, scope: ContextScope) => Promise<T>,
): Promise<T> {
  return withTenant(app.db, { orgId: org, userId: actor.userId }, async (tx) => {
    const p = await getProject(tx, project);
    if (!p) throw new Error("project not seeded");
    return fn(tx, {
      project: p,
      actor,
      resource: { organizationId: org, projectId: project, projectVisibility: p.visibility },
    });
  });
}

beforeAll(async () => {
  for (const [id, name] of [
    [dev, "Dana Dev"],
    [outsider, "Cleo Client"],
  ] as const) {
    await owner`insert into users (id, email, name) values (${id}, ${`${id}@example.test`}, ${name})`;
  }
  for (const id of [org, clientOrg]) {
    await owner`insert into organizations (id, name, slug) values (${id}, 'context', ${`context-${id}`})`;
  }
  await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${org}, ${dev}, 'member', 'active'), (${clientOrg}, ${outsider}, 'member', 'active')`;
  await owner`insert into projects (id, organization_id, name, description)
    values (${project}, ${org}, 'Checkout', ${`Checkout service. ${LONG}`}),
           (${otherProject}, ${org}, 'Other', null)`;
  await owner`insert into project_members (organization_id, project_id, user_id, role)
    values (${org}, ${project}, ${dev}, 'developer')`;
  await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
    values (${repoApi}, ${org}, ${project}, 'github', 'acme/api', 'https://github.com/acme/api', 'main'),
           (${repoWeb}, ${org}, ${project}, 'github', 'acme/web', 'https://github.com/acme/web', 'main'),
           (${otherRepo}, ${org}, ${otherProject}, 'github', 'acme/other', 'https://github.com/acme/other', 'main')`;
  const [i] = await owner`insert into repository_integrations
      (organization_id, project_id, repository_id, adapter_type, adapter_version)
    values (${org}, ${project}, ${repoApi}, 'markdown', '1') returning id`;
  integration = i?.id as string;
  await owner`insert into milestones (organization_id, project_id, name, status, target_date)
    values (${org}, ${project}, 'Beta', 'active', '2027-02-01'), (${org}, ${project}, 'GA', 'planned', null),
           (${org}, ${project}, 'Alpha', 'completed', null)`;

  // 30 synced tasks in acme/api, platform ones besides.
  await owner`insert into tasks (organization_id, project_id, integration_id, source_type, external_id, title,
      description, status, original_status, source_path, source_reference)
    select ${org}, ${project}, ${integration}, 'repository_adapter', 'API-' || n, 'API task ' || n,
      ${LONG}, case when n % 3 = 0 then 'in_progress' else 'todo' end, 'pending', 'BACKLOG.md', 'BACKLOG.md#' || n
    from generate_series(1, 30) n`;
  const [bug] =
    await owner`insert into tasks (organization_id, project_id, title, type, status, labels, assignee_id)
    values (${org}, ${project}, 'Card declined twice (REQ-2)', 'bug', 'in_progress', '{payments}', ${dev}) returning id`;
  ids.bug = bug?.id as string;
  const [done] = await owner`insert into tasks (organization_id, project_id, title, status, labels)
    values (${org}, ${project}, 'Receipt e-mail', 'done', '{REQ-4}') returning id`;
  ids.done = done?.id as string;
  const [otherTask] = await owner`insert into tasks (organization_id, project_id, title)
    values (${org}, ${otherProject}, 'Elsewhere') returning id`;
  ids.otherTask = otherTask?.id as string;

  await owner`insert into documents (organization_id, project_id, repository_id, integration_id, external_id, title,
      type, origin, content, source_path, source_reference, source_commit)
    values (${org}, ${project}, ${repoApi}, ${integration}, 'CLAUDE.md', 'CLAUDE', 'agent_instructions', 'repository',
            ${LONG}, 'CLAUDE.md', 'CLAUDE.md', ${"a".repeat(40)}),
           (${org}, ${project}, ${repoApi}, ${integration}, 'docs/architecture.md', 'Architecture', 'architecture',
            'repository', ${"Hexagonal. ".repeat(100)}, 'docs/architecture.md', 'docs/architecture.md', ${"a".repeat(40)})`;
  await owner`insert into documents (organization_id, project_id, title, type, origin, generator, content)
    values (${org}, ${project}, 'Weekly summary', 'overview', 'generated', 'weekly-report', 'Generated.')`;
  await owner`insert into documents (organization_id, project_id, title, type, visibility, created_by, content)
    values (${org}, ${project}, 'Deploy runbook', 'deployment', 'project', ${dev}, 'Run make deploy.'),
           (${org}, ${project}, 'My scratch', 'overview', 'private', ${dev}, 'mine')`;
  const [spec] = await owner`insert into documents (organization_id, project_id, title, type, created_by)
    values (${org}, ${project}, 'Receipts spec', 'specification', ${dev}) returning id`;

  await owner`insert into technical_decisions (organization_id, project_id, repository_id, integration_id, external_id,
      title, decision, context, origin, source_path, source_reference)
    values (${org}, ${project}, ${repoApi}, ${integration}, 'ADR-1', 'Use PostgreSQL',
            'PostgreSQL is the source of truth for every record', 'We need transactions', 'repository',
            'docs/adr/0001.md', 'docs/adr/0001.md')`;
  await owner`insert into technical_decisions (organization_id, project_id, title, decision, origin, author_id,
      source_removed_at)
    values (${org}, ${project}, 'Queue jobs on Redis', 'BullMQ on Redis, never as a store', 'platform', ${dev}, null),
           (${org}, ${project}, 'Use MySQL', 'Superseded by ADR-1', 'agent', ${dev}, now())`;

  const reqs =
    await owner`insert into requirements (organization_id, project_id, code, title, description, status,
      version, approval_status)
    values (${org}, ${project}, 'REQ-1', 'Pay by card', 'Visa and Mastercard', 'approved', 2, 'not_requested'),
           (${org}, ${project}, 'REQ-2', 'Retry a declined card', 'Once', 'draft', 1, 'not_requested'),
           (${org}, ${project}, 'REQ-3', 'Unrelated', '', 'draft', 1, 'not_requested'),
           (${org}, ${project}, 'REQ-4', 'Send a receipt', '', 'draft', 1, 'not_requested'),
           (${org}, ${project}, 'REQ-20', 'Not REQ-2', '', 'draft', 1, 'not_requested')
    returning id, code`;
  for (const r of reqs) ids[r.code as string] = r.id as string;
  await owner`insert into requirement_versions (organization_id, project_id, requirement_id, version, title,
      description, acceptance_criteria, status, approval_status, approved_at)
    values (${org}, ${project}, ${ids["REQ-1"] as string}, 1, 'Pay by card', 'Visa only', 'Given a Visa card…', 'approved',
            'approved', now()),
           (${org}, ${project}, ${ids["REQ-1"] as string}, 2, 'Pay by card', 'Visa and Mastercard', '', 'draft',
            'not_requested', null)`;
  await owner`insert into qa_results (organization_id, project_id, task_id, requirement_id, title)
    values (${org}, ${project}, ${ids.bug as string}, ${ids["REQ-1"] as string}, 'Card payment')`;
  await owner`insert into document_links (organization_id, project_id, document_id, entity_type, entity_id)
    values (${org}, ${project}, ${spec?.id as string}, 'task', ${ids.done as string}),
           (${org}, ${project}, ${spec?.id as string}, 'requirement', ${ids["REQ-3"] as string})`;

  // 60 events, the newest from an agent.
  await owner`insert into project_events (organization_id, project_id, repository_id, integration_id, event_type,
      schema_version, source_type, source_name, entity_type, entity_external_id, external_event_id, occurred_at,
      payload, payload_sha256)
    select ${org}, ${project}, ${repoApi}, ${integration}, 'git.push', 1, 'git_provider', 'github', 'branch', 'main',
      'evt-' || n, timestamptz '2026-12-01T00:00:00Z' + n * interval '1 hour', '{}', ${sha}
    from generate_series(1, 59) n`;
  await owner`insert into project_events (organization_id, project_id, integration_id, event_type, schema_version,
      source_type, source_name, entity_type, entity_external_id, external_event_id, occurred_at, payload,
      payload_sha256)
    values (${org}, ${project}, ${integration}, 'progress.published', 1, 'agent', 'claude-code', 'task', 'API-1',
      'agent-1', '2026-12-24T00:00:00Z', '{}', ${sha})`;
});

afterAll(async () => {
  await owner`alter table requirement_versions disable trigger requirement_versions_frozen`;
  try {
    for (const table of [
      "project_events",
      "qa_results",
      "document_links",
      "requirement_versions",
      "requirements",
      "technical_decisions",
      "document_versions",
      "documents",
      "task_versions",
      "tasks",
      "milestones",
      "repository_integrations",
      "repositories",
      "project_members",
      "audit_log",
      "projects",
      "organization_members",
    ]) {
      await owner`delete from ${owner(table)} where organization_id in (${org}, ${clientOrg})`;
    }
  } finally {
    await owner`alter table requirement_versions enable trigger requirement_versions_frozen`;
  }
  await owner`delete from organizations where id in (${org}, ${clientOrg})`;
  await owner`delete from users where id in (${dev}, ${outsider})`;
  await owner.end({ timeout: 5 });
  await app.sql.end({ timeout: 5 });
});

describe("project overview", () => {
  it("summarizes the project in one bounded answer", async () => {
    const o = await as(developer, projectOverview);
    expect(o.project.name).toBe("Checkout");
    expect(o.project.description_excerpt?.length).toBeLessThanOrEqual(CONTEXT_LIMITS.excerpt * 2);
    expect(o.milestones.map((m) => m.name)).toEqual(expect.arrayContaining(["Beta", "GA"]));
    expect(o.milestones.map((m) => m.name)).not.toContain("Alpha");
    expect(o.task_counts).toMatchObject({ todo: 20, in_progress: 11, done: 1, blocked: 0, cancelled: 0 });
    expect(o.repositories.items.map((r) => r.full_name)).toEqual(["acme/api", "acme/web"]);
    expect(o.active_tasks?.items).toHaveLength(CONTEXT_LIMITS.section);
    expect(o.active_tasks).toMatchObject({ total: 31, truncated: true });
    expect(o.known_issues?.items.map((t) => t.title)).toEqual(["Card declined twice (REQ-2)"]);
    expect(o.recent_activity?.items).toHaveLength(CONTEXT_LIMITS.section);
    expect(o.omitted).toEqual([]);
    // References only: no document body in an overview.
    for (const d of o.documents.items) expect(d).not.toHaveProperty("content");
    expect(o.documents.items.map((d) => d.title).sort()).toEqual(
      ["Architecture", "CLAUDE", "Deploy runbook", "My scratch", "Receipts spec", "Weekly summary"].sort(),
    );
    expect(JSON.stringify(o).length).toBeLessThan(20_000);
  });

  it("marks generated documents and agent events as not authoritative", async () => {
    const o = await as(developer, projectOverview);
    const weekly = o.documents.items.find((d) => d.title === "Weekly summary");
    expect(weekly?.provenance).toEqual({
      authority: "generated",
      source: expect.objectContaining({ type: "generated", name: "weekly-report" }),
    });
    const claude = o.documents.items.find((d) => d.title === "CLAUDE");
    expect(claude?.provenance).toMatchObject({
      authority: "authoritative",
      source: { type: "repository", path: "CLAUDE.md", commit: "a".repeat(40) },
    });
    expect(o.recent_activity?.items[0]).toMatchObject({
      event_type: "progress.published",
      provenance: { authority: "agent_generated", source: { type: "agent", name: "claude-code" } },
    });
  });

  it("leaves out what a share's grants do not reach", async () => {
    const o = await as(client, projectOverview);
    expect(o.omitted).toEqual(["recent_activity"]);
    expect(o.recent_activity).toBeNull();
    expect(o.task_counts?.todo).toBe(20);
    // Without document visibility, no document reaches the client.
    expect(o.documents.items).toEqual([]);
  });
});

describe("repository context", () => {
  it("gives conventions, documents, active tasks, activity and decisions of one repository", async () => {
    const r = await as(developer, (tx, s) => repositoryContext(tx, s, repoApi));
    expect(r.repository).toMatchObject({ name: "api", full_name: "acme/api", default_branch: "main" });
    expect(r.conventions.map((d) => d.path)).toEqual(["CLAUDE.md"]);
    expect(r.conventions[0]).not.toHaveProperty("content");
    expect(r.documents.items.map((d) => d.path).sort()).toEqual(["CLAUDE.md", "docs/architecture.md"]);
    expect(r.active_tasks?.items.every((t) => t.repository === "api")).toBe(true);
    expect(r.active_tasks?.total).toBe(30);
    expect(r.recent_activity?.items.every((e) => e.repository === "api")).toBe(true);
    expect(r.decisions?.items.map((d) => d.title)).toEqual(["Use PostgreSQL"]);
  });

  it("adds document content only when asked, cut to the limit", async () => {
    const r = await as(developer, (tx, s) => repositoryContext(tx, s, repoApi, { includeContent: true }));
    const claude = r.conventions[0];
    expect(claude?.content?.length).toBe(CONTEXT_LIMITS.content);
    expect(claude?.content_truncated).toBe(true);
  });

  it("refuses a repository of another project or removed", async () => {
    await expect(as(developer, (tx, s) => repositoryContext(tx, s, otherRepo))).rejects.toBeInstanceOf(
      ContextNotFoundError,
    );
    await expect(as(developer, (tx, s) => repositoryContext(tx, s, randomUUID()))).rejects.toBeInstanceOf(
      ContextNotFoundError,
    );
  });
});

describe("project tasks by status", () => {
  it("filters by status, repository and assignee, bounded by the limit", async () => {
    const inProgress = await as(developer, (tx, s) => projectTasks(tx, s, { statuses: ["in_progress"] }));
    expect(inProgress.total).toBe(11);
    expect(inProgress.items.every((t) => t.status === "in_progress")).toBe(true);
    const web = await as(developer, (tx, s) => projectTasks(tx, s, { repositoryId: repoWeb }));
    expect(web).toEqual({ items: [], total: 0, truncated: false });
    const mine = await as(developer, (tx, s) => projectTasks(tx, s, { assigneeId: dev }));
    expect(mine.items.map((t) => [t.title, t.assignee])).toEqual([
      ["Card declined twice (REQ-2)", "Dana Dev"],
    ]);

    const all = await as(developer, (tx, s) => projectTasks(tx, s, { limit: 1_000 }));
    expect(all.items).toHaveLength(32);
    const page = await as(developer, (tx, s) => projectTasks(tx, s));
    expect(page).toMatchObject({ total: 32, truncated: true });
    expect(page.items).toHaveLength(CONTEXT_LIMITS.tasks.default);
    // Descriptions are excerpts.
    expect(page.items.every((t) => (t.description_excerpt?.length ?? 0) <= CONTEXT_LIMITS.excerpt)).toBe(
      true,
    );
  });

  it("names the source of a synchronized task", async () => {
    const [t] = (await as(developer, (tx, s) => projectTasks(tx, s, { q: "API-7" }))).items;
    expect(t).toMatchObject({
      external_id: "API-7",
      repository: "api",
      original_status: "pending",
      provenance: {
        authority: "authoritative",
        source: { type: "markdown", repository: "acme/api", path: "BACKLOG.md" },
      },
    });
  });
});

describe("recent activity", () => {
  it("returns the newest events up to the limit, never more than the maximum, within a date range", async () => {
    const ten = await as(developer, (tx, s) => recentActivity(tx, s, { limit: 10 }));
    expect(ten.items).toHaveLength(10);
    expect(ten.truncated).toBe(true);
    const max = await as(developer, (tx, s) => recentActivity(tx, s, { limit: 500 }));
    expect(max.items).toHaveLength(CONTEXT_LIMITS.activity.max);
    const range = await as(developer, (tx, s) =>
      recentActivity(tx, s, {
        since: new Date("2026-12-03T00:00:00Z"),
        until: new Date("2026-12-03T05:00:00Z"),
      }),
    );
    expect(range.items.map((e) => e.occurred_at)).toEqual([
      "2026-12-03T05:00:00.000Z",
      "2026-12-03T04:00:00.000Z",
      "2026-12-03T03:00:00.000Z",
      "2026-12-03T02:00:00.000Z",
      "2026-12-03T01:00:00.000Z",
      "2026-12-03T00:00:00.000Z",
    ]);
    expect(range.truncated).toBe(false);
  });

  it("is refused to a share without activity", async () => {
    await expect(as(client, (tx, s) => recentActivity(tx, s))).rejects.toBeInstanceOf(ContextForbiddenError);
  });
});

describe("related requirements of a task", () => {
  it("finds requirements through QA results, document links and mentions, with the approved version", async () => {
    const bug = await as(developer, (tx, s) => relatedRequirements(tx, s, ids.bug as string));
    expect(bug.task.title).toBe("Card declined twice (REQ-2)");
    expect(bug.requirements.items.map((r) => [r.code, r.related_by])).toEqual([
      ["REQ-1", ["qa_result"]],
      // `REQ-2` in the title; `REQ-20` is not mentioned.
      ["REQ-2", ["mention"]],
    ]);
    const req1 = bug.requirements.items[0];
    expect(req1).toMatchObject({ version: 2, approved: { version: 1, description_excerpt: "Visa only" } });
    expect(bug.requirements.items[1]?.approved).toBeNull();

    const done = await as(developer, (tx, s) => relatedRequirements(tx, s, ids.done as string));
    expect(done.requirements.items.map((r) => [r.code, r.related_by])).toEqual([
      ["REQ-3", ["document"]],
      ["REQ-4", ["mention"]],
    ]);
    const approvedOnly = await as(developer, (tx, s) =>
      relatedRequirements(tx, s, ids.bug as string, { statuses: ["approved"] }),
    );
    expect(approvedOnly.requirements.items.map((r) => r.code)).toEqual(["REQ-1"]);
  });

  it("refuses a task of another project and a caller who reads no project knowledge", async () => {
    await expect(
      as(developer, (tx, s) => relatedRequirements(tx, s, ids.otherTask as string)),
    ).rejects.toBeInstanceOf(ContextNotFoundError);
    await expect(as(client, (tx, s) => relatedRequirements(tx, s, ids.bug as string))).rejects.toBeInstanceOf(
      ContextForbiddenError,
    );
  });
});

describe("technical decisions", () => {
  it("matches every word of the query, leaves superseded decisions out unless asked", async () => {
    const all = await as(developer, (tx, s) => technicalDecisions(tx, s));
    expect(all.items.map((d) => d.title).sort()).toEqual(["Queue jobs on Redis", "Use PostgreSQL"]);
    const q = await as(developer, (tx, s) => technicalDecisions(tx, s, { query: "postgresql transactions" }));
    expect(q.items.map((d) => d.external_id)).toEqual(["ADR-1"]);
    expect(q.items[0]?.provenance).toMatchObject({
      authority: "authoritative",
      source: { type: "repository", repository: "acme/api", path: "docs/adr/0001.md" },
    });
    const none = await as(developer, (tx, s) => technicalDecisions(tx, s, { query: "postgresql redis" }));
    expect(none.total).toBe(0);
    const withOld = await as(developer, (tx, s) => technicalDecisions(tx, s, { includeSuperseded: true }));
    const mysql = withOld.items.find((d) => d.title === "Use MySQL");
    expect(mysql).toMatchObject({ superseded: true, provenance: { authority: "agent_generated" } });
    const byRepo = await as(developer, (tx, s) => technicalDecisions(tx, s, { repositoryId: repoWeb }));
    expect(byRepo.total).toBe(0);
  });

  it("is refused to a share without document visibility", async () => {
    await expect(as(client, (tx, s) => technicalDecisions(tx, s))).rejects.toBeInstanceOf(
      ContextForbiddenError,
    );
  });
});

describe("documents by category", () => {
  it("filters by category and repository; a private document reaches only its author", async () => {
    const arch = await as(developer, (tx, s) => documentContext(tx, s, { categories: ["architecture"] }));
    expect(arch.items.map((d) => d.title)).toEqual(["Architecture"]);
    const overview = await as(developer, (tx, s) => documentContext(tx, s, { categories: ["overview"] }));
    expect(overview.items.map((d) => d.title).sort()).toEqual(["My scratch", "Weekly summary"]);
    const someoneElse: Actor = { ...developer, userId: outsider };
    const theirs = await as(someoneElse, (tx, s) => documentContext(tx, s, { categories: ["overview"] }));
    expect(theirs.items.map((d) => d.title)).toEqual(["Weekly summary"]);
  });

  it("keeps all content of a list within the budget", async () => {
    const docs = await as(developer, (tx, s) => documentContext(tx, s, { includeContent: true, limit: 50 }));
    const total = docs.items.reduce((n, d) => n + (d.content?.length ?? 0), 0);
    expect(total).toBeLessThanOrEqual(CONTEXT_LIMITS.contentBudget);
    expect(docs.items.every((d) => (d.content?.length ?? 0) <= CONTEXT_LIMITS.content)).toBe(true);
  });
});
