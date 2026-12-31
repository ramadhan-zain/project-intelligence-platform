// Audit log service (T-039, FR-10.5, AC-30, OQ-030, OQ-079, OQ-080) against real PostgreSQL: every action in
// AUDIT_ACTIONS writes its entry, entries never hold a secret, and owners and admins read their own organization's
// log only, filtered and paged.
import { randomBytes, randomUUID } from "node:crypto";
import { type AuthConfig, buildServer, CaptureMailer } from "@pip/api/server";
import { AUDIT_ACTIONS } from "@pip/contracts";
import {
  connectGithubIntegration,
  createApiToken,
  createDatabase,
  createDocumentationSource,
  createIntegrationToken,
  createSql,
  disconnectGithubIntegration,
  Keyring,
  removeDocumentationSource,
  removeTaskTracker,
  removeTaskTrackerWebhook,
  revokeApiToken,
  revokeIntegrationToken,
  setTaskTracker,
  setTaskTrackerWebhook,
  storeIntegrationSecret,
  type TenantTransaction,
  withTenant,
} from "@pip/db";
import { writeTools } from "@pip/mcp/tools/write";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = createSql(TEST_OWNER_URL);
const appSql = createSql(TEST_APP_URL);
const { db } = createDatabase(appSql);

const config: AuthConfig = {
  secret: randomBytes(32).toString("hex"),
  publicUrl: "http://localhost:3000",
  secureCookies: false,
  rateLimit: { windowSeconds: 60, max: 1000 },
};
const PASSWORD = "correct horse battery";

let app: FastifyInstance;

beforeAll(async () => {
  await owner`delete from auth_rate_limits`;
  app = buildServer({
    checks: {},
    auth: { db, config, mailer: new CaptureMailer({ log: () => {} }) },
    enqueueSync: async () => {},
  });
});

afterAll(async () => {
  await app.close();
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

type Res = Awaited<ReturnType<FastifyInstance["inject"]>>;
const sessionCookie = (res: Res) => res.cookies.find((c) => c.name === "pip_session")?.value;
const email = () => `user-${randomUUID()}@example.test`;

interface Account {
  userId: string;
  email: string;
  name: string;
  orgId: string;
  cookie: string;
}

/** Signs up a new user with their own organization (OQ-055); they are its owner. */
async function signUp(name: string, organizationName = `Org ${randomUUID().slice(0, 8)}`): Promise<Account> {
  const address = email();
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up",
    payload: { name, email: address, password: PASSWORD, organization_name: organizationName },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json();
  return {
    userId: body.user.id,
    email: address,
    name,
    orgId: body.memberships[0].organization.id,
    cookie: sessionCookie(res) as string,
  };
}

/** Adds `account` to `orgId` directly (as the owner role); returns the membership id. */
async function join(account: Account, orgId: string, role: string, status = "active"): Promise<string> {
  const [row] = await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${orgId}, ${account.userId}, ${role}, ${status}) returning id`;
  return row?.id as string;
}

function call(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  cookie?: string,
  payload?: object,
  headers: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers,
    ...(cookie ? { cookies: { pip_session: cookie } } : {}),
    ...(payload ? { payload } : {}),
  });
}

/** Asserts a 2xx and returns the JSON body (if any). */
async function ok(res: Promise<Res>) {
  const r = await res;
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.body ? r.json() : undefined;
}

const auditUrl = (orgId: string, query = "") => `/api/organizations/${orgId}/audit-log${query}`;
const tokenOf = (link: string) => decodeURIComponent(link.split("/invitations/")[1] as string);

describe("every audited action writes its entry (OQ-030, OQ-080, AC-30)", () => {
  const keyring = new Keyring(randomBytes(32).toString("hex"));
  const SECRET = `whsec_${randomBytes(12).toString("hex")}`;
  const storedFor: string[] = [];

  // Key rotation (tokens.test.ts) re-encrypts every organization's secrets: leave none under this keyring.
  afterAll(async () => {
    await owner`delete from integration_secrets where integration_id = any(${storedFor})`;
  });

  it("covers AUDIT_ACTIONS in one organization, readable through the endpoint", async () => {
    const o = await signUp("Olive Owner");
    const a = await signUp("Ada Admin");
    const m = await signUp("Max Member");

    // organization.created through POST; the owner is the caller.
    const org = await ok(call("POST", "/api/organizations", o.cookie, { name: "Audited Co" }));
    const orgId: string = org.id;
    await join(a, orgId, "admin");
    const memberId = await join(m, orgId, "member");

    // member.*
    const memberUrl = `/api/organizations/${orgId}/members/${memberId}`;
    await ok(call("PATCH", memberUrl, a.cookie, { role: "admin" }));
    await ok(call("PATCH", memberUrl, a.cookie, { role: "member" }));
    await ok(call("PATCH", memberUrl, a.cookie, { status: "suspended" }));
    await ok(call("PATCH", memberUrl, a.cookie, { status: "active" }));

    // invitation.*: created, resent, revoked; accepted by a signed-in user and by an invited sign-up.
    const invitations = `/api/organizations/${orgId}/invitations`;
    const invitee = await signUp("Ivy Invitee");
    const accepted = await ok(call("POST", invitations, a.cookie, { email: invitee.email, role: "member" }));
    const resent = await ok(call("POST", `${invitations}/${accepted.id}/resend`, a.cookie));
    await ok(call("POST", `/api/invitations/${tokenOf(resent.link)}/accept`, invitee.cookie));
    const revoked = await ok(call("POST", invitations, a.cookie, { email: email(), role: "admin" }));
    await ok(call("DELETE", `${invitations}/${revoked.id}`, a.cookie));
    const newcomer = email();
    const viaSignUp = await ok(call("POST", invitations, a.cookie, { email: newcomer, role: "member" }));
    await ok(
      app.inject({
        method: "POST",
        url: "/api/auth/sign-up",
        payload: {
          name: "Nia Newcomer",
          email: newcomer,
          password: PASSWORD,
          invitation_token: tokenOf(viaSignUp.link),
        },
      }),
    );

    // project.*, project_member.*, repository.registered
    const project = await ok(
      call("POST", "/api/projects", o.cookie, { organization_id: orgId, name: "Apollo" }),
    );
    const projectUrl = `/api/projects/${project.id}`;
    await ok(
      call("PATCH", projectUrl, o.cookie, { name: "Apollo II" }, { "if-match": String(project.version) }),
    );
    const added = await ok(
      call("POST", `${projectUrl}/members`, o.cookie, { user_id: m.userId, role: "developer" }),
    );
    await ok(call("PATCH", `${projectUrl}/members/${added.id}`, o.cookie, { role: "viewer" }));
    await ok(call("DELETE", `${projectUrl}/members/${added.id}`, o.cookie));
    const repository = await ok(
      call("POST", `${projectUrl}/repositories`, o.cookie, {
        provider: "github",
        external_id: `acme-${randomUUID().slice(0, 8)}/api`,
      }),
    );

    // document.restored, document.deleted (T-035)
    const doc = await ok(
      call("POST", `${projectUrl}/documents`, o.cookie, { title: "Spec", content: "one" }),
    );
    const docUrl = `/api/documents/${doc.id}`;
    await ok(call("PATCH", docUrl, o.cookie, { content: "two" }, { "if-match": String(doc.version) }));
    await ok(call("POST", `${docUrl}/versions/1/restore`, o.cookie));
    await ok(call("DELETE", docUrl, o.cookie));

    // Credentials, through the data layer until their routes exist (T-062, R2 integrations).
    const integrationId = randomUUID();
    await owner`insert into repository_integrations (id, organization_id, project_id, repository_id, adapter_type, adapter_version)
      values (${integrationId}, ${orgId}, ${project.id}, ${repository.id}, 'markdown', '1.0.0')`;
    const asOwner = <T>(fn: (tx: TenantTransaction) => Promise<T>) =>
      withTenant(db, { orgId, userId: o.userId }, fn);
    const ref = { organizationId: orgId, projectId: project.id as string, integrationId };
    storedFor.push(integrationId);
    await asOwner((tx) => storeIntegrationSecret(tx, keyring, { ...ref, name: "webhook_secret" }, SECRET));
    await asOwner((tx) =>
      storeIntegrationSecret(tx, keyring, { ...ref, name: "webhook_secret" }, `${SECRET}-2`),
    );
    const integrationToken = await asOwner((tx) => createIntegrationToken(tx, ref));
    expect(await asOwner((tx) => revokeIntegrationToken(tx, integrationToken.record.id))).toBe(true);
    const apiToken = await asOwner((tx) =>
      createApiToken(tx, {
        organizationId: orgId,
        userId: o.userId,
        name: "agent",
        scopes: ["read", "write"],
      }),
    );
    expect(await asOwner((tx) => revokeApiToken(tx, apiToken.record.id))).toBe(true);
    // A second revocation changes nothing and audits nothing.
    expect(await asOwner((tx) => revokeApiToken(tx, apiToken.record.id))).toBe(false);

    // sync_conflict.resolved (T-121): a conflict the event processor kept, resolved through the route.
    const [event] = await owner`insert into project_events
        (organization_id, project_id, integration_id, event_type, schema_version, source_type, source_name,
         entity_type, entity_external_id, external_event_id, occurred_at, payload, payload_sha256)
      values (${orgId}, ${project.id}, ${integrationId}, 'task.updated', 1, 'repository_adapter', 'markdown',
         'task', 'TASK-1', ${randomUUID()}, now(), '{}'::jsonb, ${"0".repeat(64)})
      returning id`;
    const [conflict] = await owner`insert into sync_conflicts
        (organization_id, project_id, event_id, entity_type, entity_external_id, field, reason, incoming, current)
      values (${orgId}, ${project.id}, ${event?.id}, 'task', 'TASK-1', 'status', 'not_owner', '"done"'::jsonb,
         '"todo"'::jsonb)
      returning id`;
    await ok(call("POST", `${projectUrl}/conflicts/${conflict?.id}/resolve`, o.cookie));

    // integration.sync_requested (T-054): a full resync of the repository, one job per integration.
    const resync = await call("POST", `/api/repositories/${repository.id}/sync`, o.cookie, { kind: "full" });
    expect(resync.statusCode).toBe(202);

    // repository.updated, repository.removed (T-122) on a second repository; integration.created / .deleted (T-040)
    // on it through the data layer, as the GitHub webhook calls it (no acting user).
    const second = await ok(
      call("POST", `${projectUrl}/repositories`, o.cookie, {
        provider: "github",
        external_id: `acme-${randomUUID().slice(0, 8)}/web`,
      }),
    );
    const secondUrl = `${projectUrl}/repositories/${second.id}`;
    await ok(
      call(
        "PATCH",
        secondUrl,
        o.cookie,
        { default_branch: "develop" },
        { "if-match": String(second.version) },
      ),
    );
    const asSystem = <T>(fn: (tx: TenantTransaction) => Promise<T>) =>
      withTenant(db, { orgId, userId: null }, fn);
    const github = await asSystem((tx) =>
      connectGithubIntegration(
        tx,
        { projectId: project.id, repositoryId: second.id },
        { installationId: 900001, githubRepositoryId: 700009, account: "acme" },
      ),
    );
    expect(await asSystem((tx) => disconnectGithubIntegration(tx, github.integrationId))).toBe(true);
    await ok(call("DELETE", secondUrl, o.cookie));

    // The agent writes (T-064) through the MCP write tools, then a person accepts them (R-17).
    const agent = writeTools(
      db,
      { userId: o.userId, token: null },
      {
        organizationId: orgId,
        userId: o.userId,
        scopes: ["read", "write"],
      },
    );
    const task = await ok(call("POST", `${projectUrl}/tasks`, o.cookie, { title: "Agent target" }));
    const status = await agent.update_task_status({ task_id: task.id, status: "in_progress", note: "On it" });
    const note = await agent.add_project_note({ project_id: project.id, text: "Agent note" });
    await agent.add_project_note({ project_id: project.id, task_id: task.id, text: "Task note" });
    await agent.publish_progress({ project_id: project.id, summary: "Halfway" });
    await agent.submit_implementation_summary({ task_id: task.id, summary: "Done", changed_files: ["a.ts"] });
    await ok(call("POST", `/api/tasks/${task.id}/accept`, o.cookie));
    await ok(call("POST", `/api/comments/${status.comment_id}/accept`, o.cookie));
    await ok(call("POST", `/api/documents/${note.note.id}/accept`, o.cookie));

    // Requirement decisions (T-080, OQ-154): reject version 1, approve the edit that follows.
    const requirement = await ok(
      call("POST", `${projectUrl}/requirements`, o.cookie, { title: "Pay by card" }),
    );
    const requirementUrl = `/api/requirements/${requirement.id}`;
    await ok(call("POST", `${requirementUrl}/versions/1/decision`, o.cookie, { decision: "rejected" }));
    await ok(call("PATCH", requirementUrl, o.cookie, { title: "Pay by any card" }, { "if-match": "1" }));
    await ok(
      call("POST", `${requirementUrl}/versions/2/decision`, o.cookie, {
        decision: "approved",
        comment: "Agreed",
      }),
    );

    // Design reference decisions (T-083, OQ-157): reject the first review, approve the second.
    const design = await ok(
      call("POST", `${projectUrl}/design-references`, o.cookie, {
        title: "Checkout",
        url: "https://www.figma.com/file/abc",
      }),
    );
    const designUrl = `/api/design-references/${design.id}`;
    await ok(call("POST", `${designUrl}/review`, o.cookie));
    await ok(call("POST", `${designUrl}/decision`, o.cookie, { decision: "rejected" }));
    await ok(call("POST", `${designUrl}/review`, o.cookie));
    await ok(call("POST", `${designUrl}/decision`, o.cookie, { decision: "approved", comment: "Agreed" }));

    // Project shares (T-082, OQ-166): share with the client's organization, change, revoke.
    const client = await signUp("Cleo Client");
    const [clientOrg] = await owner`select slug from organizations where id = ${client.orgId}`;
    const share = await ok(
      call("POST", `${projectUrl}/shares`, o.cookie, {
        organization_slug: clientOrg?.slug,
        permissions: ["task_visibility"],
      }),
    );
    await ok(
      call("PATCH", `${projectUrl}/shares/${share.id}`, o.cookie, {
        permissions: ["task_visibility", "document_visibility", "approval"],
      }),
    );

    // Change requests and approvals (T-081, OQ-177, OQ-178): one approved, one rejected, one withdrawn; a
    // client's, audited here with the client as its author; approvals asked of the client, decided and withdrawn.
    const crsUrl = `${projectUrl}/change-requests`;
    const proposal = {
      requirement_id: requirement.id,
      title: "Any card",
      proposed: { title: "Pay by any card" },
    };
    const crApproved = await ok(call("POST", crsUrl, o.cookie, proposal));
    await ok(call("POST", `/api/change-requests/${crApproved.id}/submit`, o.cookie));
    await ok(
      call("POST", `/api/change-requests/${crApproved.id}/decision`, o.cookie, { decision: "approved" }),
    );
    const crRejected = await ok(call("POST", crsUrl, o.cookie, { ...proposal, submit: true }));
    await ok(
      call("POST", `/api/change-requests/${crRejected.id}/decision`, o.cookie, { decision: "rejected" }),
    );
    const crWithdrawn = await ok(call("POST", crsUrl, o.cookie, proposal));
    await ok(call("POST", `/api/change-requests/${crWithdrawn.id}/withdraw`, o.cookie));
    const crClient = await ok(
      call("POST", `/api/portal/projects/${project.id}/change-requests`, client.cookie, proposal),
    );
    const askClient = () =>
      ok(
        call("POST", `${projectUrl}/approvals`, o.cookie, {
          entity_type: "requirement",
          entity_id: requirement.id,
          approval_type: "client",
        }),
      );
    const portalDecision = (id: string, decision: string) =>
      ok(
        call("POST", `/api/portal/projects/${project.id}/approvals/${id}/decision`, client.cookie, {
          decision,
        }),
      );
    const clientApproved = await askClient();
    await portalDecision(clientApproved.id, "approved");
    const clientRejected = await askClient();
    await portalDecision(clientRejected.id, "rejected");
    const clientWithdrawn = await askClient();
    await ok(call("POST", `/api/approvals/${clientWithdrawn.id}/withdraw`, o.cookie));

    await ok(call("DELETE", `${projectUrl}/shares/${share.id}`, o.cookie));

    // Documentation sources (T-097, OQ-175): added with a token, removed.
    const docSource = await asOwner((tx) =>
      createDocumentationSource(tx, keyring, {
        projectId: project.id as string,
        provider: "notion",
        name: "Handbook",
        configuration: { pages: ["0123456789abcdef0123456789abcdef"] },
        token: SECRET,
      }),
    );
    await asOwner((tx) => removeDocumentationSource(tx, project.id as string, docSource.id));

    // Task trackers (T-124, OQ-188): set, replaced, removed; never with the token.
    const tracker = { projectId: project.id as string, provider: "jira" as const, site: "https://acme.test" };
    await asOwner((tx) => setTaskTracker(tx, keyring, { ...tracker, email: "a@acme.test", token: SECRET }));
    await asOwner((tx) =>
      setTaskTracker(tx, keyring, { ...tracker, email: "b@acme.test", token: `${SECRET}-2` }),
    );
    // Its webhook signing secret (T-128, OQ-189): set, removed; never with the secret.
    await asOwner((tx) =>
      setTaskTrackerWebhook(tx, keyring, {
        projectId: tracker.projectId,
        provider: "jira",
        secret: `${SECRET}-hook`,
      }),
    );
    await asOwner((tx) => removeTaskTrackerWebhook(tx, tracker.projectId, "jira"));
    await asOwner((tx) => removeTaskTracker(tx, project.id as string, "jira"));

    // member.removed last: the member held a project role above.
    await ok(call("DELETE", memberUrl, a.cookie));

    const res = await call("GET", auditUrl(orgId, "?limit=100"), o.cookie);
    expect(res.statusCode).toBe(200);
    const page = res.json();
    expect(page.next_cursor).toBeNull();
    const entries: { action: string; target_id: string; actor: object; before: unknown; after: unknown }[] =
      page.items;
    expect(new Set(entries.map((e) => e.action))).toEqual(new Set(AUDIT_ACTIONS));

    // Nothing secret anywhere in the log: no secret value, no token, no hash.
    const text = JSON.stringify(entries);
    for (const secret of [
      SECRET,
      integrationToken.token.reveal(),
      apiToken.token.reveal(),
      tokenOf(resent.link),
    ]) {
      expect(text).not.toContain(secret);
    }
    const [{ hashes }] = (await owner`select array_agg(token_hash) as hashes from (
      select token_hash from integration_tokens where id = ${integrationToken.record.id}
      union all select token_hash from api_tokens where id = ${apiToken.record.id}) t`) as [
      { hashes: string[] },
    ];
    for (const hash of hashes) expect(text).not.toContain(hash);

    const one = (action: string, targetId?: string) => {
      const found = entries.filter((e) => e.action === action && (!targetId || e.target_id === targetId));
      expect(found, action).toHaveLength(1);
      return found[0];
    };
    expect(one("organization.created")).toMatchObject({
      actor: { type: "user", id: o.userId, name: "Olive Owner" },
      after: { name: "Audited Co", slug: org.slug },
    });
    expect(one("invitation.created", accepted.id)).toMatchObject({
      actor: { type: "user", id: a.userId, name: "Ada Admin" },
      after: { email: invitee.email, role: "member" },
    });
    expect(one("invitation.resent", accepted.id)).toMatchObject({ after: { state: "pending" } });
    expect(one("invitation.revoked", revoked.id)).toMatchObject({
      before: { state: "pending", role: "admin" },
      after: { state: "revoked", role: "admin" },
    });
    expect(one("invitation.accepted", accepted.id)).toMatchObject({
      actor: { type: "user", id: invitee.userId },
      after: { state: "accepted", role: "member", user_id: invitee.userId },
    });
    expect(one("invitation.accepted", viaSignUp.id)).toMatchObject({
      actor: { type: "user", name: "Nia Newcomer" },
      after: { email: newcomer, state: "accepted" },
    });
    expect(one("integration_secret.set")).toMatchObject({
      after: { integration_id: integrationId, name: "webhook_secret" },
    });
    expect(one("integration_secret.rotated")).toMatchObject({
      after: { integration_id: integrationId, name: "webhook_secret" },
    });
    expect(one("integration_token.created", integrationToken.record.id)).toMatchObject({
      after: { integration_id: integrationId, hint: integrationToken.record.hint },
    });
    expect(one("integration_token.revoked", integrationToken.record.id)).toMatchObject({
      before: { revoked_at: null },
      after: { revoked_at: expect.any(String) },
    });
    expect(one("api_token.created", apiToken.record.id)).toMatchObject({
      after: { user_id: o.userId, name: "agent", scopes: ["read", "write"], hint: apiToken.record.hint },
    });
    expect(one("api_token.revoked", apiToken.record.id)).toMatchObject({
      before: { revoked_at: null },
      after: { name: "agent", revoked_at: expect.any(String) },
    });
    expect(one("member.removed", memberId)).toMatchObject({ actor: { id: a.userId } });
    expect(one("document.restored", doc.id)).toMatchObject({
      actor: { type: "user", id: o.userId },
      before: { version: 2 },
      after: { version: 3, restored_from: 1 },
    });
    expect(one("document.deleted", doc.id)).toMatchObject({ before: { title: "Spec", version: 3 } });
    expect(one("requirement.rejected", requirement.id)).toMatchObject({
      actor: { type: "user", id: o.userId },
      before: { version: 1, approval_status: "not_requested" },
      after: { version: 1, approval_status: "rejected", comment: null },
    });
    expect(one("requirement.approved", requirement.id)).toMatchObject({
      after: { version: 2, approval_status: "approved", comment: "Agreed" },
    });
    expect(one("design_reference.rejected", design.id)).toMatchObject({
      actor: { type: "user", id: o.userId },
      before: { version: 2, approval_status: "pending" },
      after: { version: 3, approval_status: "rejected", comment: null },
    });
    expect(one("design_reference.approved", design.id)).toMatchObject({
      after: { version: 5, approval_status: "approved", comment: "Agreed" },
    });
    expect(one("project_share.created", share.id)).toMatchObject({
      actor: { type: "user", id: o.userId },
      after: { shared_with_organization_id: client.orgId, permissions: ["task_visibility"] },
    });
    expect(one("project_share.changed", share.id)).toMatchObject({
      before: { permissions: ["task_visibility"] },
      after: { permissions: ["task_visibility", "document_visibility", "approval"] },
    });
    expect(one("change_request.created", crApproved.id)).toMatchObject({
      actor: { type: "user", id: o.userId },
      after: { code: "CR-1", requirement_id: requirement.id, status: "draft", created_via: "user" },
    });
    expect(one("change_request.submitted", crApproved.id)).toMatchObject({
      before: { status: "draft" },
      after: { status: "submitted" },
    });
    expect(one("change_request.approved", crApproved.id)).toMatchObject({
      after: { status: "approved", requirement_id: requirement.id, requirement_version: 3 },
    });
    expect(one("change_request.rejected", crRejected.id)).toMatchObject({
      after: { status: "rejected", requirement_version: null },
    });
    expect(one("change_request.withdrawn", crWithdrawn.id)).toMatchObject({
      before: { status: "draft" },
      after: { status: "withdrawn" },
    });
    expect(one("change_request.created", crClient.id)).toMatchObject({
      actor: { type: "user", id: client.userId },
      after: { status: "submitted", created_via: "share" },
    });
    expect(one("change_request.submitted", crClient.id)).toMatchObject({ actor: { id: client.userId } });
    expect(one("approval.requested", clientApproved.id)).toMatchObject({
      actor: { id: o.userId },
      after: {
        entity_type: "requirement",
        entity_id: requirement.id,
        entity_version: 3,
        approval_type: "client",
      },
    });
    expect(one("approval.approved", clientApproved.id)).toMatchObject({
      actor: { type: "user", id: client.userId, name: "Cleo Client" },
      after: { status: "approved", entity_version: 3 },
    });
    expect(one("approval.rejected", clientRejected.id)).toMatchObject({ actor: { id: client.userId } });
    expect(one("approval.withdrawn", clientWithdrawn.id)).toMatchObject({
      actor: { id: o.userId },
      after: { status: "withdrawn" },
    });
    expect(one("project_share.revoked", share.id)).toMatchObject({
      before: { shared_with_organization_id: client.orgId },
    });
    expect(one("documentation_source.created", docSource.id)).toMatchObject({
      after: { provider: "notion", name: "Handbook" },
    });
    expect(JSON.stringify(one("documentation_source.created", docSource.id))).not.toContain(SECRET);
    expect(one("documentation_source.removed", docSource.id)).toMatchObject({
      before: { provider: "notion", name: "Handbook" },
    });
    expect(one("task_tracker.set")).toMatchObject({ after: { provider: "jira", email: "a@acme.test" } });
    expect(one("task_tracker.rotated")).toMatchObject({ after: { provider: "jira", email: "b@acme.test" } });
    expect(one("task_tracker.removed")).toMatchObject({ before: { provider: "jira", email: "b@acme.test" } });
    expect(one("task_tracker.webhook_set")).toMatchObject({ after: { provider: "jira", replaced: false } });
    expect(one("task_tracker.webhook_removed")).toMatchObject({ before: { provider: "jira" } });
    expect(JSON.stringify(entries.filter((e) => e.action.startsWith("task_tracker.")))).not.toContain(SECRET);
    expect(one("integration.sync_requested", integrationId)).toMatchObject({
      actor: { type: "user", id: o.userId },
      after: { kind: "full", repository_id: repository.id, job_id: resync.json().jobs[0].job_id },
    });
    expect(one("repository.updated", second.id)).toMatchObject({
      actor: { type: "user", id: o.userId },
      before: { default_branch: "main" },
      after: { default_branch: "develop" },
    });
    expect(one("repository.removed", second.id)).toMatchObject({
      actor: { type: "user", id: o.userId },
      before: { external_id: second.external_id },
    });
    expect(one("integration.created", github.integrationId)).toMatchObject({
      actor: { type: "system", id: null },
      after: { repository_id: second.id, adapter_type: "github", installation_id: 900001 },
    });
    expect(one("integration.deleted", github.integrationId)).toMatchObject({
      actor: { type: "system", id: null },
      after: { status: "paused" },
    });
    expect(one("sync_conflict.resolved", conflict?.id as string)).toMatchObject({
      actor: { type: "user", id: o.userId },
      before: { resolved_at: null },
      after: { field: "status", event_id: event?.id, resolved_at: expect.any(String) },
    });
  });

  it("audits the organization a sign-up creates, with the new user as actor", async () => {
    const u = await signUp("Sam Signup", "Fresh Start");
    const rows = await owner`select actor_type, actor_id, action, after from audit_log
      where organization_id = ${u.orgId}`;
    expect(rows.map((r) => ({ ...r }))).toEqual([
      {
        actor_type: "user",
        actor_id: u.userId,
        action: "organization.created",
        after: { name: "Fresh Start", slug: expect.any(String) },
      },
    ]);
  });

  it("names `system` as the actor when the context has no user", async () => {
    const u = await signUp("Sys Owner");
    const project = await ok(
      call("POST", "/api/projects", u.cookie, { organization_id: u.orgId, name: "Sys" }),
    );
    const repository = await ok(
      call("POST", `/api/projects/${project.id}/repositories`, u.cookie, {
        provider: "github",
        external_id: `acme-${randomUUID().slice(0, 8)}/sys`,
      }),
    );
    const integrationId = randomUUID();
    await owner`insert into repository_integrations (id, organization_id, project_id, repository_id, adapter_type, adapter_version)
      values (${integrationId}, ${u.orgId}, ${project.id}, ${repository.id}, 'markdown', '1.0.0')`;
    const { record } = await withTenant(db, { orgId: u.orgId }, (tx) =>
      createIntegrationToken(tx, { organizationId: u.orgId, projectId: project.id, integrationId }),
    );
    const [row] =
      await owner`select actor_type, actor_id, project_id from audit_log where target_id = ${record.id}`;
    expect({ ...row }).toEqual({ actor_type: "system", actor_id: null, project_id: project.id });
  });
});

describe("GET /api/organizations/:orgId/audit-log (FR-10.5)", () => {
  /** An organization with an owner, an admin, a member who manages a project, and a suspended admin. */
  async function team() {
    const o = await signUp("Olive Owner");
    const a = await signUp("Ada Admin");
    const m = await signUp("Max Manager");
    const s = await signUp("Sue Suspended");
    await join(a, o.orgId, "admin");
    await join(m, o.orgId, "member");
    await join(s, o.orgId, "admin", "suspended");
    const project = await ok(
      call("POST", "/api/projects", o.cookie, { organization_id: o.orgId, name: "Apollo" }),
    );
    await ok(
      call("POST", `/api/projects/${project.id}/members`, o.cookie, { user_id: m.userId, role: "manager" }),
    );
    return { o, a, m, s, projectId: project.id as string };
  }

  it("answers owners and admins; 403 to members and project managers; 404 to suspended and outsiders", async () => {
    const { o, a, m, s } = await team();
    const outsider = await signUp("Otto Outsider");
    expect((await call("GET", auditUrl(o.orgId), o.cookie)).statusCode).toBe(200);
    expect((await call("GET", auditUrl(o.orgId), a.cookie)).statusCode).toBe(200);
    const refused = await call("GET", auditUrl(o.orgId), m.cookie);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: "forbidden" });
    expect((await call("GET", auditUrl(o.orgId), s.cookie)).statusCode).toBe(404);
    expect((await call("GET", auditUrl(o.orgId), outsider.cookie)).statusCode).toBe(404);
    expect((await call("GET", auditUrl(o.orgId))).statusCode).toBe(401);
  });

  it("returns the caller's organization only, never another's", async () => {
    const { o } = await team();
    const other = await signUp("Other Owner");
    const mine = (await call("GET", auditUrl(o.orgId, "?limit=100"), o.cookie)).json().items;
    const theirs = (await call("GET", auditUrl(other.orgId, "?limit=100"), other.cookie)).json().items;
    expect(mine.length).toBeGreaterThan(0);
    expect(theirs.map((e: { target_id: string }) => e.target_id)).toEqual([other.orgId]);
    const theirIds = new Set(theirs.map((e: { id: string }) => e.id));
    expect(mine.some((e: { id: string }) => theirIds.has(e.id))).toBe(false);
    // Asking for another organization's log with one's own session is refused.
    expect((await call("GET", auditUrl(other.orgId), o.cookie)).statusCode).toBe(404);
  });

  describe("filters and cursor, on seeded entries", () => {
    let o: Account;
    let projectId: string;
    const base = Date.parse("2026-06-01T12:00:00Z");
    const at = (minutes: number) => new Date(base + minutes * 60_000).toISOString();
    const otherActor = randomUUID();

    beforeAll(async () => {
      ({ o, projectId } = await team());
      const seed = [
        { minutes: 0, action: "project.updated", actor: o.userId, project: projectId, target: "p" },
        { minutes: 1, action: "member.role_changed", actor: o.userId, project: null, target: "m1" },
        { minutes: 2, action: "member.removed", actor: otherActor, project: null, target: "m2" },
        { minutes: 3, action: "api_token.created", actor: otherActor, project: null, target: "t1" },
        { minutes: 4, action: "repository.registered", actor: o.userId, project: projectId, target: "r1" },
      ];
      for (const e of seed) {
        await owner`insert into audit_log (organization_id, project_id, actor_type, actor_id, action, target_type, target_id, created_at)
          values (${o.orgId}, ${e.project}, 'user', ${e.actor}, ${e.action}, 'seeded', ${e.target}, ${at(e.minutes)})`;
      }
    });

    const seeded = async (query: string) => {
      const res = await call("GET", auditUrl(o.orgId, `?target_type=seeded&${query}`), o.cookie);
      expect(res.statusCode, res.body).toBe(200);
      return res.json() as {
        items: { target_id: string; actor: { name: string | null } }[];
        next_cursor: string | null;
      };
    };
    const targets = (page: { items: { target_id: string }[] }) => page.items.map((e) => e.target_id);

    it("lists newest first, and pages with the cursor to the end", async () => {
      const first = await seeded("limit=2");
      expect(targets(first)).toEqual(["r1", "t1"]);
      const second = await seeded(`limit=2&cursor=${first.next_cursor}`);
      expect(targets(second)).toEqual(["m2", "m1"]);
      const third = await seeded(`limit=2&cursor=${second.next_cursor}`);
      expect(targets(third)).toEqual(["p"]);
      expect(third.next_cursor).toBeNull();
    });

    it("filters by action (repeated), actor, project, target and date range", async () => {
      expect(targets(await seeded("action=member.removed&action=member.role_changed"))).toEqual(["m2", "m1"]);
      expect(targets(await seeded(`actor_id=${otherActor}`))).toEqual(["t1", "m2"]);
      expect(targets(await seeded(`project_id=${projectId}`))).toEqual(["r1", "p"]);
      expect(targets(await seeded("target_id=m1"))).toEqual(["m1"]);
      expect(targets(await seeded(`from=${at(1)}&to=${at(3)}`))).toEqual(["t1", "m2", "m1"]);
    });

    it("names the actor when the user exists, null otherwise", async () => {
      const page = await seeded("limit=100");
      const byTarget = Object.fromEntries(page.items.map((e) => [e.target_id, e.actor]));
      expect(byTarget.r1).toEqual({ type: "user", id: o.userId, name: "Olive Owner" });
      expect(byTarget.t1).toEqual({ type: "user", id: otherActor, name: null });
    });

    it("rejects an unknown action, a reversed range and a bad cursor", async () => {
      for (const query of [
        "action=project.deleted",
        `from=${at(3)}&to=${at(1)}`,
        "cursor=bm9wZQ",
        "actor_id=nope",
      ]) {
        const res = await call("GET", auditUrl(o.orgId, `?${query}`), o.cookie);
        expect(res.statusCode, query).toBe(400);
        expect(res.json()).toMatchObject({ error: "validation_failed" });
      }
    });
  });
});
