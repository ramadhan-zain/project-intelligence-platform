// Document, decision and document link schema (T-023, FR-2.4, FR-2.5, FR-11.4) against real PostgreSQL
// (make test-integration). Tenants are seeded as the owner (RLS does not apply to the table owner);
// documents are written as the app role.
import { randomUUID } from "node:crypto";
import {
  createDatabase,
  createDocument,
  type Document,
  documentLinks,
  documents,
  documentVersions,
  type NewDocument,
  type TenantTransaction,
  technicalDecisions,
  updateDocument,
} from "@pip/db";
import { and, asc, eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

// Children first: the order rows are deleted in.
const DOCUMENT_TABLES = ["document_links", "technical_decisions", "document_versions", "documents"] as const;

const owner = postgres(TEST_OWNER_URL, { max: 1, onnotice: () => {} });
// Two connections, so concurrent updates really run in parallel.
const app = createDatabase(postgres(TEST_APP_URL, { max: 2 }));

// Drizzle wraps driver errors; the PostgreSQL message is on `cause`.
const pgError = (pattern: RegExp) =>
  expect.objectContaining({ cause: expect.objectContaining({ message: expect.stringMatching(pattern) }) });

interface Tenant {
  org: string;
  user: string;
  project: string;
  otherProject: string;
  /** Two repositories of `project`, each with one integration. */
  repositories: [string, string];
  integrations: [string, string];
}

async function seedTenant(label: string): Promise<Tenant> {
  const t: Tenant = {
    org: randomUUID(),
    user: randomUUID(),
    project: randomUUID(),
    otherProject: randomUUID(),
    repositories: [randomUUID(), randomUUID()],
    integrations: [randomUUID(), randomUUID()],
  };
  await owner`insert into users (id, email, name) values (${t.user}, ${`${t.user}@example.test`}, ${label})`;
  await owner`insert into organizations (id, name, slug) values (${t.org}, ${label}, ${`${label}-${t.org}`})`;
  await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${t.org}, ${t.user}, 'owner', 'active')`;
  for (const project of [t.project, t.otherProject]) {
    await owner`insert into projects (id, organization_id, name) values (${project}, ${t.org}, ${label})`;
  }
  for (const [i, repository] of t.repositories.entries()) {
    await owner`insert into repositories (id, organization_id, project_id, provider, external_id, url, default_branch)
      values (${repository}, ${t.org}, ${t.project}, 'github', ${repository}, 'https://github.com/x/y', 'main')`;
    await owner`insert into repository_integrations (id, organization_id, project_id, repository_id, adapter_type, adapter_version)
      values (${t.integrations[i] ?? ""}, ${t.org}, ${t.project}, ${repository}, 'markdown', '1.0.0')`;
  }
  return t;
}

let a: Tenant;
let b: Tenant;

beforeAll(async () => {
  a = await seedTenant("documents-a");
  b = await seedTenant("documents-b");
});

afterAll(async () => {
  const tenants = [a, b].filter(Boolean);
  const orgs = tenants.map((t) => t.org);
  for (const table of [
    ...DOCUMENT_TABLES,
    "repository_integrations",
    "repositories",
    "projects",
    "organization_members",
  ]) {
    await owner`delete from ${owner(table)} where organization_id = any(${orgs})`;
  }
  await owner`delete from organizations where id = any(${orgs})`;
  await owner`delete from users where id = any(${tenants.map((t) => t.user)})`;
  await owner.end({ timeout: 5 });
  await app.sql.end({ timeout: 5 });
});

const as = <T>(t: Tenant, fn: (tx: TenantTransaction) => Promise<T>) =>
  app.withTenant({ orgId: t.org, userId: t.user }, fn);
const asSystem = <T>(t: Tenant, fn: (tx: TenantTransaction) => Promise<T>) =>
  app.withTenant({ orgId: t.org }, fn);
const native = (t: Tenant, extra: Partial<NewDocument> = {}): NewDocument => ({
  organizationId: t.org,
  projectId: t.project,
  title: "Native document",
  content: "# Native",
  ...extra,
});
const synced = (t: Tenant, externalId: string, extra: Partial<NewDocument> = {}): NewDocument => ({
  ...native(t),
  origin: "repository",
  repositoryId: t.repositories[0],
  integrationId: t.integrations[0],
  externalId,
  sourcePath: `docs/${externalId}.md`,
  sourceReference: `docs/${externalId}.md@main`,
  sourceCommit: "abc123",
  ...extra,
});
const create = (t: Tenant, values: NewDocument): Promise<Document> =>
  as(t, (tx) => createDocument(tx, values));
const history = (t: Tenant, documentId: string) =>
  as(t, (tx) =>
    tx
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.documentId, documentId))
      .orderBy(asc(documentVersions.version)),
  );
const decision = (t: Tenant, extra: Partial<typeof technicalDecisions.$inferInsert> = {}) => ({
  organizationId: t.org,
  projectId: t.project,
  title: "Use PostgreSQL",
  decision: "PostgreSQL is the source of truth",
  ...extra,
});

describe("columns (FR-2.4)", () => {
  it("a synchronized document keeps every canonical field and its source", async () => {
    const values = synced(a, "ARCH", {
      title: "System Architecture",
      type: "architecture",
      format: "markdown",
      content: "# Architecture",
      visibility: "project",
      sourceBranch: "main",
      sourceUrl: "https://github.com/x/y/blob/abc123/docs/ARCH.md",
      sourceUpdatedAt: new Date("2026-11-20T10:00:00Z"),
      metadata: { original_type: "arch" },
    });
    const document = await asSystem(a, (tx) => createDocument(tx, values));
    const [stored] = await as(a, (tx) => tx.select().from(documents).where(eq(documents.id, document.id)));
    expect(stored).toMatchObject({ ...values, source: a.integrations[0], version: 1, createdBy: null });
    expect(stored?.updatedAt).toBeInstanceOf(Date);
  });

  it("a platform document needs no source and records its creator", async () => {
    expect(await create(a, native(a))).toMatchObject({
      source: "platform",
      origin: "platform",
      type: "custom",
      format: "markdown",
      visibility: "organization",
      externalId: null,
      integrationId: null,
      generator: null,
      metadata: {},
      createdBy: a.user,
    });
  });

  it.each([
    ["type", { type: "manual" }, /documents_type_check/],
    ["format", { format: "pdf" }, /documents_format_check/],
    ["origin", { origin: "ai" }, /documents_origin_check/],
    ["visibility", { visibility: "public" }, /documents_visibility_check/],
    ["a generator on a platform document", { generator: "weekly-report@1" }, /documents_generator_check/],
  ])("rejects %s", async (_, extra, error) => {
    await expect(create(a, native(a, extra))).rejects.toEqual(pgError(error));
  });

  it("a document the platform holds has no integration", async () => {
    const values = synced(a, "HELD", { origin: "upload" });
    await expect(create(a, values)).rejects.toEqual(pgError(/documents_origin_source_check/));
  });

  it("a repository document needs an integration, a path, an external id and a source reference", async () => {
    const cases: [Partial<NewDocument>, RegExp][] = [
      [{ integrationId: null }, /documents_origin_source_check/],
      [{ sourcePath: null }, /documents_origin_source_check/],
      [{ externalId: null }, /documents_source_reference_check/],
      [{ sourceReference: null }, /documents_source_reference_check/],
    ];
    for (const [missing, error] of cases) {
      await expect(create(a, synced(a, "NOREF", missing))).rejects.toEqual(pgError(error));
    }
  });
});

describe("origin (FR-11.1, BR-003)", () => {
  it("a generated document is flagged origin = generated at column level, with its generator", async () => {
    const generated = await asSystem(a, (tx) =>
      createDocument(tx, native(a, { title: "Weekly", origin: "generated", generator: "weekly-report@1" })),
    );
    await create(a, native(a, { origin: "agent" }));
    const rows = await as(a, (tx) =>
      tx
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.projectId, a.project), eq(documents.origin, "generated"))),
    );
    expect(rows).toEqual([{ id: generated.id }]);
  });

  it("a generated document needs its generator", async () => {
    await expect(create(a, native(a, { origin: "generated" }))).rejects.toEqual(
      pgError(/documents_generator_check/),
    );
  });

  it("origin cannot be changed through a patch", async () => {
    const document = await create(a, native(a, { origin: "agent" }));
    const patch = { title: "Accepted", origin: "platform" } as Parameters<typeof updateDocument>[2];
    expect(await as(a, (tx) => updateDocument(tx, document.id, patch))).toMatchObject({
      title: "Accepted",
      origin: "agent",
    });
  });
});

describe("unique (project_id, source, external_id)", () => {
  it("rejects a duplicate from the same source", async () => {
    await create(a, synced(a, "DUP"));
    await expect(create(a, synced(a, "DUP"))).rejects.toEqual(
      pgError(/documents_project_source_external_key/),
    );
  });

  it("two repositories of one project may use the same external id", async () => {
    const first = await create(a, synced(a, "README"));
    const second = await create(
      a,
      synced(a, "README", { repositoryId: a.repositories[1], integrationId: a.integrations[1] }),
    );
    expect(second.id).not.toBe(first.id);
  });
});

describe("history (FR-11.4)", () => {
  it("creation writes version 1 with content, acting user and commit", async () => {
    const document = await create(a, synced(a, "V1", { type: "overview" }));
    const rows = await history(a, document.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      version: 1,
      title: "Native document",
      content: "# Native",
      sourceCommit: "abc123",
      changedBy: a.user,
    });
    expect(rows[0]?.changedFields).toEqual([
      "title",
      "type",
      "format",
      "content",
      "visibility",
      "sourcePath",
      "sourceCommit",
      "sourceReference",
    ]);
    expect(rows[0]?.snapshot).toMatchObject({
      type: "overview",
      visibility: "organization",
      sourceUrl: null,
    });
    expect(rows[0]?.snapshot).not.toHaveProperty("content");
  });

  it("every content change writes one version row and keeps the earlier content", async () => {
    const document = await create(a, native(a));
    const edited = await as(a, (tx) => updateDocument(tx, document.id, { content: "# Edited" }));
    expect(edited).toMatchObject({ version: 2, content: "# Edited" });
    await as(a, (tx) => updateDocument(tx, document.id, { content: "# Again", visibility: "private" }));

    const rows = await history(a, document.id);
    expect(rows.map((r) => [r.version, r.content, r.changedFields])).toEqual([
      [1, "# Native", ["title", "type", "format", "content", "visibility"]],
      [2, "# Edited", ["content"]],
      [3, "# Again", ["content", "visibility"]],
    ]);
    expect(rows.map((r) => (r.snapshot as { visibility: string }).visibility)).toEqual([
      "organization",
      "organization",
      "private",
    ]);
  });

  it("a synchronized change records the commit it was read at and no user", async () => {
    const document = await create(a, synced(a, "SYNC"));
    await asSystem(a, (tx) =>
      updateDocument(tx, document.id, { content: "# From Git", sourceCommit: "def456" }),
    );
    expect((await history(a, document.id)).map((r) => [r.version, r.sourceCommit, r.changedBy])).toEqual([
      [1, "abc123", a.user],
      [2, "def456", null],
    ]);
  });

  it("a patch that changes nothing writes no version", async () => {
    const document = await create(a, native(a, { metadata: { k: 1 } }));
    const same = await as(a, (tx) =>
      updateDocument(tx, document.id, { content: document.content, metadata: { k: 1 }, title: undefined }),
    );
    expect(same).toEqual(document);
    expect(await history(a, document.id)).toHaveLength(1);
  });

  it("identity fields cannot be changed through a patch", async () => {
    const document = await create(a, native(a));
    const patch = { title: "Renamed", projectId: a.otherProject, externalId: "x", version: 99 };
    expect(await as(a, (tx) => updateDocument(tx, document.id, patch))).toMatchObject({
      title: "Renamed",
      projectId: a.project,
      externalId: null,
      version: 2,
    });
  });

  it("no version row, no update: a failing history insert leaves the document unchanged", async () => {
    const document = await create(a, native(a));
    // Occupy version 2, so the helper's history insert fails after its document update.
    await owner`insert into document_versions (organization_id, project_id, document_id, version, title, content, changed_fields, snapshot)
      values (${a.org}, ${a.project}, ${document.id}, 2, 't', 'c', '{}', '{}')`;
    await expect(as(a, (tx) => updateDocument(tx, document.id, { content: "Lost" }))).rejects.toEqual(
      pgError(/document_versions_document_version_key/),
    );
    const [stored] = await as(a, (tx) => tx.select().from(documents).where(eq(documents.id, document.id)));
    expect(stored).toEqual(document);
  });

  it("concurrent updates get consecutive versions", async () => {
    const document = await create(a, native(a));
    await Promise.all([
      as(a, (tx) => updateDocument(tx, document.id, { title: "Concurrent" })),
      as(a, (tx) => updateDocument(tx, document.id, { content: "# Concurrent" })),
    ]);
    expect((await history(a, document.id)).map((r) => r.version)).toEqual([1, 2, 3]);
    const [stored] = await as(a, (tx) => tx.select().from(documents).where(eq(documents.id, document.id)));
    expect(stored).toMatchObject({ title: "Concurrent", content: "# Concurrent", version: 3 });
  });

  it("the app role can neither change nor delete versions", async () => {
    const document = await create(a, native(a));
    const denied = pgError(/permission denied for table document_versions/);
    const attempts: ((tx: TenantTransaction) => Promise<unknown>)[] = [
      (tx) =>
        tx
          .update(documentVersions)
          .set({ content: "Rewritten" })
          .where(eq(documentVersions.documentId, document.id)),
      (tx) => tx.delete(documentVersions).where(eq(documentVersions.documentId, document.id)),
      (tx) => tx.execute(sql`truncate document_versions`),
    ];
    for (const attempt of attempts) await expect(as(a, attempt)).rejects.toEqual(denied);
    expect(await history(a, document.id)).toHaveLength(1);
  });

  it("holds exactly INSERT and SELECT on versions for the app role", async () => {
    const grants = await owner`select privilege_type as p from information_schema.role_table_grants
      where table_schema = 'public' and table_name = 'document_versions' and grantee = 'pip_app' order by 1`;
    expect(grants.map((g) => g.p)).toEqual(["INSERT", "SELECT"]);
  });
});

describe("technical decisions (FR-2.5)", () => {
  it("a platform decision keeps every field and its author", async () => {
    const values = decision(a, { context: "Need one store", consequences: "Redis only for queues" });
    const [stored] = await as(a, (tx) => tx.insert(technicalDecisions).values(values).returning());
    expect(stored).toMatchObject({ ...values, origin: "platform", source: "platform", authorId: a.user });
    expect(stored?.createdAt).toBeInstanceOf(Date);
  });

  it("a synchronized decision keeps its source reference, document and source author", async () => {
    const adr = await create(a, synced(a, "ADR-001", { type: "technical_decision" }));
    const values = decision(a, {
      origin: "repository",
      repositoryId: a.repositories[0],
      integrationId: a.integrations[0],
      externalId: "ADR-001",
      documentId: adr.id,
      authorName: "Jane Doe",
      sourcePath: "docs/adr/ADR-001.md",
      sourceReference: "docs/adr/ADR-001.md@main",
      sourceCommit: "abc123",
    });
    const [stored] = await asSystem(a, (tx) => tx.insert(technicalDecisions).values(values).returning());
    expect(stored).toMatchObject({ ...values, source: a.integrations[0], authorId: null });
  });

  it("rejects a decision without its source or author", async () => {
    const repository = { origin: "repository", integrationId: a.integrations[0], externalId: "ADR-X" };
    const cases: [Partial<typeof technicalDecisions.$inferInsert>, RegExp][] = [
      [{ origin: "imported" }, /technical_decisions_origin_check/],
      [{ origin: "repository" }, /technical_decisions_origin_source_check/],
      [
        { integrationId: a.integrations[0], externalId: "ADR-X", sourceReference: "x" },
        /technical_decisions_origin_source_check/,
      ],
      [repository, /technical_decisions_source_reference_check/],
    ];
    for (const [extra, error] of cases) {
      await expect(as(a, (tx) => tx.insert(technicalDecisions).values(decision(a, extra)))).rejects.toEqual(
        pgError(error),
      );
    }
    // A system job has no acting user, so a platform or agent decision there has no author.
    for (const origin of ["platform", "agent"]) {
      await expect(
        asSystem(a, (tx) => tx.insert(technicalDecisions).values(decision(a, { origin }))),
      ).rejects.toEqual(pgError(/technical_decisions_author_check/));
    }
  });

  it("the decision's document belongs to its project", async () => {
    const elsewhere = await create(a, native(a, { projectId: a.otherProject }));
    await expect(
      as(a, (tx) => tx.insert(technicalDecisions).values(decision(a, { documentId: elsewhere.id }))),
    ).rejects.toEqual(pgError(/technical_decisions_document_fk/));
  });
});

describe("document links (OQ-031)", () => {
  it("links a document to an entity once", async () => {
    const spec = await create(a, native(a, { type: "specification" }));
    const link = {
      organizationId: a.org,
      projectId: a.project,
      documentId: spec.id,
      entityType: "requirement",
      entityId: randomUUID(),
    };
    const [stored] = await as(a, (tx) => tx.insert(documentLinks).values(link).returning());
    expect(stored).toMatchObject({ ...link, createdBy: a.user });
    await expect(as(a, (tx) => tx.insert(documentLinks).values(link))).rejects.toEqual(
      pgError(/document_links_document_entity_key/),
    );
  });

  it("rejects an unknown entity type, a self link and a document from another project", async () => {
    const document = await create(a, native(a));
    const base = { organizationId: a.org, projectId: a.project, documentId: document.id };
    const cases: [typeof documentLinks.$inferInsert, RegExp][] = [
      [{ ...base, entityType: "user", entityId: randomUUID() }, /document_links_entity_type_check/],
      [{ ...base, entityType: "document", entityId: document.id }, /document_links_self_check/],
      [
        { ...base, projectId: a.otherProject, entityType: "task", entityId: randomUUID() },
        /document_links_document_fk/,
      ],
    ];
    for (const [values, error] of cases) {
      await expect(as(a, (tx) => tx.insert(documentLinks).values(values))).rejects.toEqual(pgError(error));
    }
  });
});

describe("tenant isolation", () => {
  it.each(DOCUMENT_TABLES)("%s has row level security and the tenant_isolation policy", async (table) => {
    const [row] = await owner`
      select c.relrowsecurity as rls,
        exists (select 1 from pg_policies p where p.tablename = c.relname and p.policyname = 'tenant_isolation') as policy
      from pg_class c where c.relname = ${table} and c.relnamespace = 'public'::regnamespace`;
    expect(row).toEqual({ rls: true, policy: true });
  });

  it("a cross-org select returns nothing, and neither does one outside withTenant", async () => {
    for (const t of [a, b]) {
      const document = await create(t, native(t));
      await as(t, async (tx) => {
        await tx.insert(technicalDecisions).values(decision(t));
        await tx.insert(documentLinks).values({
          organizationId: t.org,
          projectId: t.project,
          documentId: document.id,
          entityType: "task",
          entityId: randomUUID(),
        });
      });
    }
    for (const table of DOCUMENT_TABLES) {
      const query = sql`select distinct organization_id as org from ${sql.identifier(table)}`;
      for (const t of [a, b]) {
        expect([...(await as(t, (tx) => tx.execute(query)))]).toEqual([{ org: t.org }]);
      }
      expect(await app.db.execute(query)).toHaveLength(0);
    }
  });

  it("updateDocument does not reach another organization's document", async () => {
    const document = await create(b, native(b));
    expect(await as(a, (tx) => updateDocument(tx, document.id, { content: "Hijacked" }))).toBeNull();
    const [stored] = await as(b, (tx) => tx.select().from(documents).where(eq(documents.id, document.id)));
    expect(stored).toEqual(document);
  });

  it("rejects a document written into another organization", async () => {
    await expect(create(a, native(b))).rejects.toEqual(pgError(/row-level security/));
  });

  it("a document and a decision stay in their organization: project, repository and integration", async () => {
    const cases: [NewDocument, RegExp][] = [
      [native(a, { projectId: b.project }), /documents_project_fk/],
      [synced(a, "X", { repositoryId: b.repositories[0] }), /documents_repository_fk/],
      [synced(a, "X", { integrationId: b.integrations[0] }), /documents_integration_fk/],
    ];
    for (const [values, error] of cases) {
      await expect(create(a, values)).rejects.toEqual(pgError(error));
    }
    await expect(
      as(a, (tx) => tx.insert(technicalDecisions).values(decision(a, { projectId: b.project }))),
    ).rejects.toEqual(pgError(/technical_decisions_project_fk/));
  });
});
