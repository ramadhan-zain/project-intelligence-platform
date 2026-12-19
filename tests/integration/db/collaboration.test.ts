// Requirements, change requests, design references, approvals, QA results and project shares (T-026, FR-2.3,
// FR-2.8, FR-2.9, FR-2.11, FR-10.3, FR-10.4) against real PostgreSQL (make test-integration). Tenants are
// seeded as the owner; rows are written as the app role under RLS.
import { randomUUID } from "node:crypto";
import {
  APPROVAL_ENTITY_TYPES,
  approvals,
  changeRequests,
  createDatabase,
  designReferences,
  projectShares,
  qaResults,
  requirements,
  requirementVersions,
  SHARE_PERMISSION_FLAGS,
  type TenantTransaction,
} from "@pip/db";
import { APPROVAL_TARGETS, SHARE_PERMISSIONS } from "@pip/domain";
import { and, eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

// Children first: the order rows are deleted in.
const TABLES = [
  "project_shares",
  "qa_results",
  "approvals",
  "design_references",
  "change_requests",
  "requirement_versions",
  "requirements",
  "tasks",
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
  task: string;
}

async function seedTenant(label: string): Promise<Tenant> {
  const t: Tenant = { org: randomUUID(), user: randomUUID(), project: randomUUID(), task: randomUUID() };
  await owner`insert into users (id, email, name) values (${t.user}, ${`${t.user}@example.test`}, ${label})`;
  await owner`insert into organizations (id, name, slug) values (${t.org}, ${label}, ${`${label}-${t.org}`})`;
  await owner`insert into projects (id, organization_id, name) values (${t.project}, ${t.org}, ${label})`;
  await owner`insert into tasks (id, organization_id, project_id, title, status)
    values (${t.task}, ${t.org}, ${t.project}, 'Task', 'todo')`;
  return t;
}

let a: Tenant;
let b: Tenant;

beforeAll(async () => {
  a = await seedTenant("collab-a");
  b = await seedTenant("collab-b");
});

afterAll(async () => {
  const tenants = [a, b].filter(Boolean);
  const orgs = tenants.map((t) => t.org);
  // Approved versions are frozen even for the owner; the trigger is disabled only to clean up.
  await owner`alter table requirement_versions disable trigger requirement_versions_frozen`;
  try {
    for (const table of TABLES) await owner`delete from ${owner(table)} where organization_id = any(${orgs})`;
  } finally {
    await owner`alter table requirement_versions enable trigger requirement_versions_frozen`;
  }
  await owner`delete from organizations where id = any(${orgs})`;
  await owner`delete from users where id = any(${tenants.map((t) => t.user)})`;
  await owner.end({ timeout: 5 });
  await app.sql.end({ timeout: 5 });
});

const as = <T>(t: Tenant, fn: (tx: TenantTransaction) => Promise<T>) =>
  app.withTenant({ orgId: t.org, userId: t.user }, fn);

async function newRequirement(t: Tenant, code = `REQ-${Math.floor(Math.random() * 1e6)}`) {
  return as(t, async (tx) => {
    const [req] = await tx
      .insert(requirements)
      .values({
        organizationId: t.org,
        projectId: t.project,
        code,
        title: "Sign in",
        acceptanceCriteria: "Given a user, when they sign in, then they see the dashboard",
        priority: "high",
      })
      .returning();
    if (!req) throw new Error("no requirement");
    await tx.insert(requirementVersions).values({
      organizationId: t.org,
      projectId: t.project,
      requirementId: req.id,
      version: 1,
      title: req.title,
      description: req.description,
      acceptanceCriteria: req.acceptanceCriteria,
      priority: req.priority,
      status: req.status,
    });
    return req;
  });
}

it("allows the same share flags and approval targets as the permission evaluator", () => {
  expect([...SHARE_PERMISSION_FLAGS]).toEqual([...SHARE_PERMISSIONS]);
  expect([...APPROVAL_ENTITY_TYPES]).toEqual([...APPROVAL_TARGETS]);
});

describe("requirements and versions", () => {
  it("stores the FR-2.3 fields with defaults, and the code is unique in the project", async () => {
    const req = await newRequirement(a, "REQ-1");
    expect(req).toMatchObject({
      code: "REQ-1",
      status: "draft",
      version: 1,
      priority: "high",
      approvalStatus: "not_requested",
      createdBy: a.user,
    });
    await expect(newRequirement(a, "REQ-1")).rejects.toEqual(pgError(/requirements_project_code_key/));
    // Another organization's project may use the same code.
    await expect(newRequirement(b, "REQ-1")).resolves.toMatchObject({ code: "REQ-1" });
  });

  it("lets a version change until it is approved, then refuses UPDATE and DELETE", async () => {
    const req = await newRequirement(a);
    const version = () =>
      and(eq(requirementVersions.requirementId, req.id), eq(requirementVersions.version, 1));

    await as(a, (tx) =>
      tx.update(requirementVersions).set({ title: "Sign in with e-mail" }).where(version()),
    );
    await as(a, (tx) =>
      tx
        .update(requirementVersions)
        .set({ approvalStatus: "approved", approvedAt: new Date(), approvedBy: a.user })
        .where(version()),
    );

    await expect(
      as(a, (tx) => tx.update(requirementVersions).set({ title: "Changed" }).where(version())),
    ).rejects.toEqual(pgError(/requirement version 1 is approved and cannot change/));
    await expect(as(a, (tx) => tx.delete(requirementVersions).where(version()))).rejects.toEqual(
      pgError(/is approved and cannot change/),
    );
    // Not even the owner role changes it.
    await expect(
      owner`update requirement_versions set title = 'x' where requirement_id = ${req.id}`,
    ).rejects.toThrow(/is approved and cannot change/);

    const [row] = await as(a, (tx) => tx.select().from(requirementVersions).where(version()));
    expect(row).toMatchObject({ title: "Sign in with e-mail", approvalStatus: "approved" });

    // The next version is a new row and starts open.
    await as(a, (tx) =>
      tx.insert(requirementVersions).values({
        organizationId: a.org,
        projectId: a.project,
        requirementId: req.id,
        version: 2,
        title: "Sign in with e-mail or GitHub",
        description: "",
        acceptanceCriteria: "",
        status: "draft",
      }),
    );
    await expect(
      as(a, (tx) =>
        tx
          .update(requirementVersions)
          .set({ title: "v2 edited" })
          .where(and(eq(requirementVersions.requirementId, req.id), eq(requirementVersions.version, 2))),
      ),
    ).resolves.toBeDefined();
  });

  it("requires approved_at exactly when a version is approved", async () => {
    const req = await newRequirement(a);
    await expect(
      as(a, (tx) =>
        tx
          .update(requirementVersions)
          .set({ approvalStatus: "approved" })
          .where(eq(requirementVersions.requirementId, req.id)),
      ),
    ).rejects.toEqual(pgError(/requirement_versions_approved_check/));
  });
});

describe("change requests and design references", () => {
  it("numbers change requests CR-<n> per project with an impact list", async () => {
    const req = await newRequirement(a);
    const [cr] = await as(a, (tx) =>
      tx
        .insert(changeRequests)
        .values({
          organizationId: a.org,
          projectId: a.project,
          code: "CR-1",
          requirementId: req.id,
          title: "Add GitHub sign-in",
          reason: "Client request",
          impact: [{ entity_type: "task", entity_id: a.task }],
        })
        .returning(),
    );
    expect(cr).toMatchObject({ status: "draft", requirementId: req.id });
    for (const code of ["CR-0", "cr-2", "CR-x"]) {
      await expect(
        as(a, (tx) =>
          tx.insert(changeRequests).values({ organizationId: a.org, projectId: a.project, code, title: "x" }),
        ),
      ).rejects.toEqual(pgError(/change_requests_code_check/));
    }
    await expect(
      as(a, (tx) =>
        tx
          .insert(changeRequests)
          .values({ organizationId: a.org, projectId: a.project, code: "CR-9", title: "x", impact: {} }),
      ),
    ).rejects.toEqual(pgError(/change_requests_impact_check/));
  });

  it("links a design by URL to a requirement or task of the same project only", async () => {
    const req = await newRequirement(a);
    await as(a, (tx) =>
      tx.insert(designReferences).values({
        organizationId: a.org,
        projectId: a.project,
        title: "Sign-in screen",
        url: "https://www.figma.com/file/abc",
        requirementId: req.id,
        taskId: a.task,
      }),
    );
    await expect(
      as(a, (tx) =>
        tx
          .insert(designReferences)
          .values({ organizationId: a.org, projectId: a.project, title: "x", url: "ftp://example.test" }),
      ),
    ).rejects.toEqual(pgError(/design_references_url_check/));
    // Tenant b's task is not in tenant a's project.
    await expect(
      as(a, (tx) =>
        tx.insert(designReferences).values({
          organizationId: a.org,
          projectId: a.project,
          title: "x",
          url: "https://example.test",
          taskId: b.task,
        }),
      ),
    ).rejects.toEqual(pgError(/design_references_task_fk/));
  });
});

describe("approvals", () => {
  it("references (entity_type, entity_id) and records the decision", async () => {
    const req = await newRequirement(a);
    const [approval] = await as(a, (tx) =>
      tx
        .insert(approvals)
        .values({
          organizationId: a.org,
          projectId: a.project,
          entityType: "requirement",
          entityId: req.id,
          entityVersion: 1,
          approvalType: "client",
        })
        .returning(),
    );
    expect(approval).toMatchObject({ status: "pending", requestedBy: a.user, approverId: null });

    const decided = await as(a, (tx) =>
      tx
        .update(approvals)
        .set({ status: "approved", approverId: a.user, decidedAt: new Date(), comment: "Looks good" })
        .where(eq(approvals.id, approval?.id ?? ""))
        .returning(),
    );
    expect(decided[0]).toMatchObject({ status: "approved", comment: "Looks good" });

    const [found] = await as(a, (tx) =>
      tx
        .select()
        .from(approvals)
        .where(and(eq(approvals.entityType, "requirement"), eq(approvals.entityId, req.id))),
    );
    expect(found?.id).toBe(approval?.id);
  });

  it("refuses an unknown target type, a decision without approver, and a version on a non-requirement", async () => {
    const base = { organizationId: a.org, projectId: a.project, entityId: randomUUID() };
    await expect(as(a, (tx) => tx.insert(approvals).values({ ...base, entityType: "task" }))).rejects.toEqual(
      pgError(/approvals_entity_type_check/),
    );
    await expect(
      as(a, (tx) =>
        tx.insert(approvals).values({ ...base, entityType: "change_request", status: "approved" }),
      ),
    ).rejects.toEqual(pgError(/approvals_decision_check/));
    await expect(
      as(a, (tx) => tx.insert(approvals).values({ ...base, entityType: "change_request", entityVersion: 1 })),
    ).rejects.toEqual(pgError(/approvals_entity_version_check/));
  });
});

describe("QA results", () => {
  it("references a task and/or a requirement, and a completed test has a result and time", async () => {
    const req = await newRequirement(a);
    const base = { organizationId: a.org, projectId: a.project, title: "Sign-in happy path" };
    await as(a, (tx) => tx.insert(qaResults).values({ ...base, taskId: a.task }));
    await as(a, (tx) => tx.insert(qaResults).values({ ...base, requirementId: req.id }));
    const [done] = await as(a, (tx) =>
      tx
        .insert(qaResults)
        .values({
          ...base,
          taskId: a.task,
          requirementId: req.id,
          testStatus: "completed",
          result: "passed",
          testedAt: new Date(),
        })
        .returning(),
    );
    expect(done).toMatchObject({ testerId: a.user, result: "passed" });

    await expect(as(a, (tx) => tx.insert(qaResults).values(base))).rejects.toEqual(
      pgError(/qa_results_target_check/),
    );
    await expect(
      as(a, (tx) => tx.insert(qaResults).values({ ...base, taskId: a.task, testStatus: "completed" })),
    ).rejects.toEqual(pgError(/qa_results_completed_check/));
    await expect(
      as(a, (tx) => tx.insert(qaResults).values({ ...base, taskId: a.task, result: "passed" })),
    ).rejects.toEqual(pgError(/qa_results_completed_check/));
  });
});

describe("project shares", () => {
  it("carries the FR-10.4 flags and revoked_at; one live share per organization", async () => {
    const share = { organizationId: a.org, projectId: a.project, sharedWithOrganizationId: b.org };
    const [live] = await as(a, (tx) =>
      tx
        .insert(projectShares)
        .values({ ...share, permissions: ["task_visibility", "approval", "comment"] })
        .returning(),
    );
    expect(live).toMatchObject({ revokedAt: null, createdBy: a.user });

    await expect(
      as(a, (tx) => tx.insert(projectShares).values({ ...share, permissions: ["read_only"] })),
    ).rejects.toEqual(pgError(/project_shares_live_key/));

    // The shared-with organization reads its share, and may not change it.
    const seen = await as(b, (tx) => tx.select().from(projectShares));
    expect(seen.map((s) => s.id)).toEqual([live?.id]);
    const changed = await as(b, (tx) =>
      tx
        .update(projectShares)
        .set({ permissions: ["approval"] })
        .where(eq(projectShares.id, live?.id ?? ""))
        .returning(),
    );
    expect(changed).toHaveLength(0);

    await as(a, (tx) =>
      tx
        .update(projectShares)
        .set({ revokedAt: new Date(), revokedBy: a.user })
        .where(eq(projectShares.id, live?.id ?? "")),
    );
    // A revoked share frees the slot for a new one.
    await as(a, (tx) => tx.insert(projectShares).values({ ...share, permissions: ["read_only"] }));
  });

  it("refuses unknown flags, no flags, and sharing with the project's own organization", async () => {
    const share = { organizationId: a.org, projectId: a.project };
    await expect(
      as(a, (tx) =>
        tx
          .insert(projectShares)
          .values({ ...share, sharedWithOrganizationId: b.org, permissions: ["admin"] }),
      ),
    ).rejects.toEqual(pgError(/project_shares_permissions_check/));
    await expect(
      as(a, (tx) =>
        tx.insert(projectShares).values({ ...share, sharedWithOrganizationId: b.org, permissions: [] }),
      ),
    ).rejects.toEqual(pgError(/project_shares_permissions_check/));
    await expect(
      as(a, (tx) =>
        tx
          .insert(projectShares)
          .values({ ...share, sharedWithOrganizationId: a.org, permissions: ["read_only"] }),
      ),
    ).rejects.toEqual(pgError(/project_shares_other_organization_check/));
  });
});

describe("tenant isolation", () => {
  it("hides every collaboration row from another organization", async () => {
    await newRequirement(a);
    for (const table of [
      requirements,
      requirementVersions,
      changeRequests,
      designReferences,
      approvals,
      qaResults,
    ]) {
      const rows = await as(b, (tx) => tx.select().from(table).where(eq(table.organizationId, a.org)));
      expect(rows).toHaveLength(0);
    }
    await expect(
      as(b, (tx) =>
        tx
          .insert(requirements)
          .values({ organizationId: a.org, projectId: a.project, code: "REQ-X", title: "x" }),
      ),
    ).rejects.toEqual(pgError(/row-level security/));
  });
});
