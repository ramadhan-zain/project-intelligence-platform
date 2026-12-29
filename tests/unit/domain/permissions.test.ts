// Permission evaluation (T-017): ARCHITECTURE.md §6 matrix, FR-1.5, FR-10.2, FR-10.4, BR-014, BR-015.
import * as db from "@pip/db";
import {
  type Action,
  type Actor,
  can,
  canChangeMembership,
  DOCUMENT_VISIBILITIES,
  MEMBERSHIP_STATUSES,
  ORGANIZATION_ROLES,
  PROJECT_ROLES,
  PROJECT_VISIBILITIES,
  type ProjectRole,
  type Resource,
  SHARE_PERMISSIONS,
  type SharePermission,
} from "@pip/domain";
import { describe, expect, it } from "vitest";

const ORG = "org-a";
const OTHER_ORG = "org-c";
const CLIENT_ORG = "org-b";
const PROJECT = "project-1";
const OTHER_PROJECT = "project-2";
const USER = "user-1";

const orgResource: Resource = { organizationId: ORG };
const project = (over: Partial<Resource> = {}): Resource => ({
  organizationId: ORG,
  projectId: PROJECT,
  projectVisibility: "members",
  ...over,
});
const doc = (visibility: "organization" | "project" | "shared" | "private", createdBy = "someone") =>
  project({ document: { visibility, createdBy } });

const share = (permissions: readonly SharePermission[] = SHARE_PERMISSIONS, over = {}) => ({
  projectId: PROJECT,
  organizationId: CLIENT_ORG,
  permissions,
  revokedAt: null,
  ...over,
});

const internal = (orgRole: "owner" | "admin" | "member", projectRole?: ProjectRole): Actor => ({
  userId: USER,
  organizations: [{ organizationId: ORG, role: orgRole, status: "active" }],
  projects: projectRole ? [{ projectId: PROJECT, role: projectRole }] : [],
  shares: [],
});

const client = (permissions: readonly SharePermission[] = SHARE_PERMISSIONS): Actor => ({
  userId: USER,
  organizations: [{ organizationId: CLIENT_ORG, role: "member", status: "active" }],
  projects: [{ projectId: PROJECT, role: "client" }],
  shares: [share(permissions)],
});

/** Every FR-10.4 flag except read_only: the client column of the matrix. */
const FULL_CLIENT_SHARE = SHARE_PERMISSIONS.filter((p) => p !== "read_only");

const COLUMNS: Record<string, Actor> = {
  owner: internal("owner"),
  admin: internal("admin"),
  manager: internal("member", "manager"),
  developer: internal("member", "developer"),
  designer: internal("member", "designer"),
  qa: internal("member", "qa"),
  viewer: internal("member", "viewer"),
  client: client(FULL_CLIENT_SHARE),
};

// One row per matrix cell group; columns in COLUMNS order. Y = allowed, - = denied.

const MATRIX: [string, Action, Resource, string][] = [
  ["manage org, members, integrations", "organization.manage", orgResource, "YY------"],
  ["create projects (OQ-071)", "project.create", orgResource, "YY------"],
  ["manage project, members, shares", "project.manage", project(), "YYY-----"],
  ["read project overview", "project.read", project(), "YYYYYYYY"],
  ["read tasks", "task.read", project(), "YYYYYYYY"],
  ["read activity", "activity.read", project(), "YYYYYYY-"],
  ["read internal docs", "document.read", doc("project"), "YYYYYYY-"],
  ["read shared docs", "document.read", doc("shared"), "YYYYYYYY"],
  ["write tasks", "task.write", project(), "YYYYYY--"],
  ["write native documents", "document.write", project(), "YYYYYY--"],
  ["write comments", "comment.write", project(), "YYYYYY-Y"],
  ["read requirements (T-080; shares: T-082)", "requirement.read", project(), "YYYYYYY-"],
  ["create and edit requirements", "requirement.create", project(), "YYY-----"],
  ["create change requests", "change_request.create", project(), "YYY----Y"],
  ["approve a requirement", "approval.decide", project({ approvalTarget: "requirement" }), "YYY----Y"],
  [
    "approve a design reference",
    "approval.decide",
    project({ approvalTarget: "design_reference" }),
    "YYY-Y--Y",
  ],
  ["record QA results", "qa_result.write", project(), "YYY--Y--"],
  ["publish design references (T-083)", "design_reference.write", project(), "YYY-Y---"],
];

const cells = MATRIX.flatMap(([row, action, resource, expected]) =>
  Object.entries(COLUMNS).map(([column, actor], i) => ({
    row,
    column,
    action,
    resource,
    actor,
    allowed: expected[i] === "Y",
  })),
);

describe("permission matrix (ARCHITECTURE.md §6)", () => {
  it.each(cells)("$row — $column → $allowed", ({ actor, action, resource, allowed }) => {
    expect(can(actor, action, resource)).toBe(allowed);
  });
});

describe("shared-organization client (BR-014, FR-10.4)", () => {
  const FLAG_ACTIONS: [SharePermission, Action, Resource][] = [
    ["task_visibility", "task.read", project()],
    ["document_visibility", "document.read", doc("shared")],
    ["comment", "comment.write", project()],
    ["approval", "approval.decide", project({ approvalTarget: "deliverable" })],
    ["approval", "change_request.create", project()],
  ];

  it.each(FLAG_ACTIONS)("needs %s for %s", (flag, action, resource) => {
    expect(can(client([flag]), action, resource)).toBe(true);
    expect(can(client(FULL_CLIENT_SHARE.filter((p) => p !== flag)), action, resource)).toBe(false);
  });

  it("reads the project overview with any live share", () => {
    expect(can(client([]), "project.read", project())).toBe(true);
  });

  it("read_only blocks every write whatever the other flags", () => {
    const actor = client(SHARE_PERMISSIONS);
    expect(can(actor, "comment.write", project())).toBe(false);
    expect(can(actor, "approval.decide", project({ approvalTarget: "requirement" }))).toBe(false);
    expect(can(actor, "change_request.create", project())).toBe(false);
    expect(can(actor, "task.read", project())).toBe(true);
    expect(can(actor, "document.read", doc("shared"))).toBe(true);
  });

  it.each(["organization", "project", "private"] as const)(
    "never reads a %s document, even its own",
    (visibility) => {
      expect(can(client(), "document.read", doc(visibility, USER))).toBe(false);
    },
  );

  it.each([
    "activity.read",
    "task.write",
    "requirement.read",
    "requirement.create",
    "qa_result.write",
    "project.manage",
  ] as const)("never gets %s", (action) => {
    expect(can(client(SHARE_PERMISSIONS), action, project())).toBe(false);
  });

  it("loses everything once the share is revoked", () => {
    const actor: Actor = { ...client(), shares: [share(FULL_CLIENT_SHARE, { revokedAt: new Date() })] };
    expect(can(actor, "project.read", project())).toBe(false);
    expect(can(actor, "task.read", project())).toBe(false);
  });

  it("gets nothing from a client project role without a share", () => {
    expect(can({ ...client(), shares: [] }, "project.read", project())).toBe(false);
  });

  it.each(["invited", "suspended"] as const)(
    "gets nothing while %s in the shared-with organization",
    (status) => {
      const actor: Actor = {
        ...client(),
        organizations: [{ organizationId: CLIENT_ORG, role: "member", status }],
      };
      expect(can(actor, "project.read", project())).toBe(false);
    },
  );

  it("gets nothing from a share made to an organization it does not belong to", () => {
    const actor: Actor = { ...client(), shares: [share(FULL_CLIENT_SHARE, { organizationId: OTHER_ORG })] };
    expect(can(actor, "task.read", project())).toBe(false);
  });
});

describe("a share stays inside its project (BR-015)", () => {
  const actor = client(FULL_CLIENT_SHARE);

  it.each(["project.read", "task.read", "comment.write", "change_request.create"] as const)(
    "%s on another project of the same organization is denied",
    (action) => {
      expect(can(actor, action, project({ projectId: OTHER_PROJECT }))).toBe(false);
      expect(
        can(actor, action, project({ projectId: OTHER_PROJECT, projectVisibility: "organization" })),
      ).toBe(false);
    },
  );

  it("grants nothing at organization level", () => {
    expect(can(actor, "organization.manage", orgResource)).toBe(false);
  });

  it("reads no organization-visible document of the originating organization", () => {
    expect(can(actor, "document.read", doc("organization"))).toBe(false);
  });

  it("ignores a share to the project's own organization", () => {
    const self: Actor = {
      userId: USER,
      organizations: [{ organizationId: ORG, role: "member", status: "active" }],
      projects: [],
      shares: [share(FULL_CLIENT_SHARE, { organizationId: ORG })],
    };
    expect(can(self, "task.read", project())).toBe(false);
  });
});

describe("members of the project's organization (FR-10.2, OQ-051)", () => {
  it("an org member without a project role reads an organization-visible project as a viewer", () => {
    const actor = internal("member");
    const open = project({ projectVisibility: "organization" });
    expect(can(actor, "task.read", open)).toBe(true);
    expect(can(actor, "task.write", open)).toBe(false);
  });

  it("an org member without a project role gets nothing on a members-only project", () => {
    expect(can(internal("member"), "project.read", project())).toBe(false);
    expect(can(internal("member"), "document.read", doc("project"))).toBe(false);
  });

  it("an organization-visible document is open to every active org member", () => {
    expect(can(internal("member"), "document.read", doc("organization"))).toBe(true);
  });

  it.each(["invited", "suspended"] as const)("an org member who is %s gets nothing", (status) => {
    const actor: Actor = {
      ...internal("admin", "manager"),
      organizations: [{ organizationId: ORG, role: "admin", status }],
    };
    expect(can(actor, "project.read", project())).toBe(false);
    expect(can(actor, "organization.manage", orgResource)).toBe(false);
  });

  it("an owner has no rights in another organization", () => {
    const elsewhere = project({ organizationId: OTHER_ORG, projectId: OTHER_PROJECT });
    expect(can(internal("owner"), "project.read", elsewhere)).toBe(false);
    expect(can(internal("owner"), "organization.manage", { organizationId: OTHER_ORG })).toBe(false);
  });

  it("a project role covers only its own project", () => {
    expect(can(internal("member", "manager"), "task.write", project({ projectId: OTHER_PROJECT }))).toBe(
      false,
    );
  });

  it("a private document is open to its creator only, not to admins (OQ-045)", () => {
    expect(can(internal("member", "viewer"), "document.read", doc("private", USER))).toBe(true);
    expect(can(internal("owner"), "document.read", doc("private"))).toBe(false);
    expect(can(internal("member", "manager"), "document.read", doc("private"))).toBe(false);
  });
});

describe("incomplete requests are denied", () => {
  const owner = internal("owner");
  it.each([
    ["document.read without a document", "document.read", project()],
    ["approval.decide without a target", "approval.decide", project()],
    ["a project action without a project", "task.read", orgResource],
    ["organization.manage on a project", "organization.manage", project()],
    ["project.create on a project", "project.create", project()],
  ] as [string, Action, Resource][])("%s", (_label, action, resource) => {
    expect(can(owner, action, resource)).toBe(false);
  });
});

describe("role and value lists match the database", () => {
  it("uses the same values as @pip/db", () => {
    expect(ORGANIZATION_ROLES).toEqual(db.ORGANIZATION_ROLES);
    expect(PROJECT_ROLES).toEqual(db.PROJECT_ROLES);
    expect(MEMBERSHIP_STATUSES).toEqual(db.MEMBERSHIP_STATUSES);
    expect(PROJECT_VISIBILITIES).toEqual(db.PROJECT_VISIBILITIES);
    expect(DOCUMENT_VISIBILITIES).toEqual(db.DOCUMENT_VISIBILITIES);
  });
});

describe("canChangeMembership (OQ-067)", () => {
  it("lets an owner change any membership, to any role", () => {
    for (const target of ORGANIZATION_ROLES) {
      expect(canChangeMembership("owner", target)).toBe(true);
      for (const next of ORGANIZATION_ROLES) expect(canChangeMembership("owner", target, next)).toBe(true);
    }
  });

  it("lets an admin change admins and members, never an owner and never to owner", () => {
    expect(canChangeMembership("admin", "member")).toBe(true);
    expect(canChangeMembership("admin", "admin", "member")).toBe(true);
    expect(canChangeMembership("admin", "member", "admin")).toBe(true);
    expect(canChangeMembership("admin", "owner")).toBe(false);
    expect(canChangeMembership("admin", "owner", "member")).toBe(false);
    expect(canChangeMembership("admin", "member", "owner")).toBe(false);
  });

  it("lets a member change nothing", () => {
    for (const target of ORGANIZATION_ROLES) expect(canChangeMembership("member", target)).toBe(false);
  });
});
