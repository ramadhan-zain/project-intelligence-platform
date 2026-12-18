// Organization invitations (T-119, FR-1.2, R-02, OQ-028, OQ-055, OQ-056, OQ-060–OQ-064) against real PostgreSQL.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { type AuthConfig, buildServer, CaptureMailer } from "@pip/api/server";
import { createDatabase, createSql } from "@pip/db";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

const owner = createSql(TEST_OWNER_URL);
const appSql = createSql(TEST_APP_URL);
const { db } = createDatabase(appSql);

const PUBLIC_URL = "http://localhost:3000";
const config: AuthConfig = {
  secret: randomBytes(32).toString("hex"),
  publicUrl: PUBLIC_URL,
  secureCookies: false,
  rateLimit: { windowSeconds: 60, max: 1000 },
};
const PASSWORD = "correct horse battery";

const mailer = new CaptureMailer({ log: () => {} });
let app: FastifyInstance;

beforeAll(async () => {
  await owner`delete from auth_rate_limits`;
  app = buildServer({ checks: {}, auth: { db, config, mailer } });
});

beforeEach(() => {
  mailer.messages.length = 0;
});

afterAll(async () => {
  await app.close();
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

type Res = Awaited<ReturnType<FastifyInstance["inject"]>>;
const email = () => `user-${randomUUID()}@example.test`;
const sessionCookie = (res: Res) => res.cookies.find((c) => c.name === "pip_session")?.value;

interface Account {
  userId: string;
  email: string;
  orgId: string;
  cookie: string;
}

/** Signs up a new user with their own organization (OQ-055); they are its owner. */
async function newOwner(organizationName = "Acme Robotics"): Promise<Account> {
  const address = email();
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up",
    payload: { name: "Olive Owner", email: address, password: PASSWORD, organization_name: organizationName },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json();
  return {
    userId: body.user.id,
    email: address,
    orgId: body.memberships[0].organization.id,
    cookie: sessionCookie(res) as string,
  };
}

/** Gives `account` a membership in `orgId` directly (as the owner role), for role checks. */
async function addMember(account: Account, orgId: string, role: string, status = "active") {
  await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${orgId}, ${account.userId}, ${role}, ${status})`;
}

function call(method: "GET" | "POST" | "DELETE", url: string, cookie?: string, payload?: object) {
  return app.inject({
    method,
    url,
    ...(cookie ? { cookies: { pip_session: cookie } } : {}),
    ...(payload ? { payload } : {}),
  });
}

const invite = (by: Account, body: object, orgId = by.orgId) =>
  call("POST", `/api/organizations/${orgId}/invitations`, by.cookie, body);

/** The token in an invitation link. */
const tokenOf = (link: string) => decodeURIComponent(link.split("/invitations/")[1] as string);

describe("invitations table", () => {
  it("stores only the token's hash, under RLS", async () => {
    const admin = await newOwner();
    const res = await invite(admin, { email: email(), role: "member" });
    expect(res.statusCode).toBe(201);
    const { id, link } = res.json();
    const token = tokenOf(link);
    expect(token).toMatch(/^pip_inv_[A-Za-z0-9_-]{43}$/);

    const [row] = await owner`select token_hash from invitations where id = ${id}`;
    expect(row?.token_hash).toBe(createHash("sha256").update(token).digest("hex"));
    const all = await owner`select * from invitations where id = ${id}`;
    expect(JSON.stringify(all)).not.toContain(token);

    // The app role sees nothing without a tenant, and nothing of another organization.
    expect(await appSql`select 1 from invitations where id = ${id}`).toHaveLength(0);
    const other = await newOwner("Other Org");
    const seen = await appSql.begin(async (tx) => {
      await tx`select set_config('app.org_id', ${other.orgId}, true)`;
      return tx`select 1 from invitations where id = ${id}`;
    });
    expect(seen).toHaveLength(0);
  });

  it("refuses an update of the invited e-mail or role by the app role", async () => {
    const admin = await newOwner();
    const { id } = (await invite(admin, { email: email(), role: "member" })).json();
    await expect(
      appSql.begin(async (tx) => {
        await tx`select set_config('app.org_id', ${admin.orgId}, true)`;
        await tx`update invitations set role = 'owner' where id = ${id}`;
      }),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("admin routes", () => {
  it("creates an invitation, e-mails the link and returns it once", async () => {
    const admin = await newOwner("Invite Co");
    const address = email();
    const res = await invite(admin, { email: address.toUpperCase(), role: "admin" });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({
      email: address,
      role: "admin",
      state: "pending",
      invited_by: { name: "Olive Owner" },
    });
    expect(body.link).toMatch(new RegExp(`^${PUBLIC_URL}/invitations/pip_inv_`));
    const days = (Date.parse(body.expires_at) - Date.parse(body.sent_at)) / 86_400_000;
    expect(days).toBeCloseTo(7, 2);

    expect(mailer.messages).toHaveLength(1);
    expect(mailer.messages[0]).toMatchObject({
      to: address,
      subject: "Olive Owner invited you to Invite Co",
    });
    expect(mailer.messages[0]?.text).toContain(body.link);

    const list = await call("GET", `/api/organizations/${admin.orgId}/invitations`, admin.cookie);
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual({ items: [{ ...body, link: undefined }], next_cursor: null });
    expect(JSON.stringify(list.json())).not.toContain("pip_inv_");
  });

  it("lists by state", async () => {
    const admin = await newOwner();
    const a = (await invite(admin, { email: email(), role: "member" })).json();
    const b = (await invite(admin, { email: email(), role: "member" })).json();
    await call("DELETE", `/api/organizations/${admin.orgId}/invitations/${b.id}`, admin.cookie);
    const url = `/api/organizations/${admin.orgId}/invitations`;
    const pending = (await call("GET", `${url}?state=pending`, admin.cookie)).json();
    expect(pending.items.map((i: { id: string }) => i.id)).toEqual([a.id]);
    const both = (await call("GET", `${url}?state=pending&state=revoked`, admin.cookie)).json();
    expect(both.items).toHaveLength(2);
  });

  it("refuses an e-mail that is already a member, or already has a pending invitation", async () => {
    const admin = await newOwner();
    const member = await newOwner("Member's own");
    await addMember(member, admin.orgId, "member");
    const taken = await invite(admin, { email: member.email.toUpperCase(), role: "member" });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error).toBe("already_member");

    const address = email();
    expect((await invite(admin, { email: address, role: "member" })).statusCode).toBe(201);
    const again = await invite(admin, { email: address, role: "admin" });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("invitation_exists");
  });

  it("replaces an expired pending invitation to the same e-mail", async () => {
    const admin = await newOwner();
    const address = email();
    const first = (await invite(admin, { email: address, role: "member" })).json();
    await owner`update invitations set sent_at = now() - interval '8 days', expires_at = now() - interval '1 day'
      where id = ${first.id}`;
    const second = await invite(admin, { email: address, role: "member" });
    expect(second.statusCode).toBe(201);
    const [old] = await owner`select status from invitations where id = ${first.id}`;
    expect(old?.status).toBe("expired");
  });

  it("resends with a new link and expiry; the previous link stops working", async () => {
    const admin = await newOwner();
    const first = (await invite(admin, { email: email(), role: "member" })).json();
    const res = await call(
      "POST",
      `/api/organizations/${admin.orgId}/invitations/${first.id}/resend`,
      admin.cookie,
    );
    expect(res.statusCode).toBe(200);
    const resent = res.json();
    expect(resent.id).toBe(first.id);
    expect(resent.link).not.toBe(first.link);
    expect(mailer.messages).toHaveLength(2);
    expect((await call("GET", `/api/invitations/${tokenOf(first.link)}`)).statusCode).toBe(404);
    expect((await call("GET", `/api/invitations/${tokenOf(resent.link)}`)).json().state).toBe("pending");
  });

  it("revokes a pending invitation; its link is refused", async () => {
    const admin = await newOwner();
    const inv = (await invite(admin, { email: email(), role: "member" })).json();
    const url = `/api/organizations/${admin.orgId}/invitations/${inv.id}`;
    expect((await call("DELETE", url, admin.cookie)).statusCode).toBe(204);
    const again = await call("DELETE", url, admin.cookie);
    expect(again.statusCode).toBe(410);
    expect(again.json()).toMatchObject({
      error: "invitation_unavailable",
      message: "This invitation is revoked",
    });
    expect((await call("POST", `${url}/resend`, admin.cookie)).statusCode).toBe(410);

    const invitee = await newOwner();
    const res = await call("POST", `/api/invitations/${tokenOf(inv.link)}/accept`, invitee.cookie);
    expect(res.statusCode).toBe(410);
  });

  it("answers 403 to a member, 404 outside the organization, 401 without a session", async () => {
    const admin = await newOwner();
    const plain = await newOwner();
    await addMember(plain, admin.orgId, "member");
    const outsider = await newOwner();
    const suspended = await newOwner();
    await addMember(suspended, admin.orgId, "admin", "suspended");
    const url = `/api/organizations/${admin.orgId}/invitations`;
    const body = { email: email(), role: "member" };

    for (const [who, status, error] of [
      [plain, 403, "forbidden"],
      [outsider, 404, "not_found"],
      [suspended, 404, "not_found"],
    ] as const) {
      const create = await call("POST", url, who.cookie, body);
      expect([create.statusCode, create.json().error]).toEqual([status, error]);
      expect((await call("GET", url, who.cookie)).statusCode).toBe(status);
    }
    const inv = (await invite(admin, body)).json();
    for (const path of [`${url}/${inv.id}/resend`]) {
      expect((await call("POST", path, plain.cookie)).statusCode).toBe(403);
    }
    expect((await call("DELETE", `${url}/${inv.id}`, plain.cookie)).statusCode).toBe(403);
    expect((await call("GET", url)).statusCode).toBe(401);
    // An invitation of another organization is not found through this one.
    expect(
      (await call("DELETE", `/api/organizations/${outsider.orgId}/invitations/${inv.id}`, outsider.cookie))
        .statusCode,
    ).toBe(404);
  });

  it("lets only an owner invite an owner (OQ-062)", async () => {
    const org = await newOwner();
    const admin = await newOwner();
    await addMember(admin, org.orgId, "admin");
    const asAdmin = await invite(admin, { email: email(), role: "owner" }, org.orgId);
    expect([asAdmin.statusCode, asAdmin.json().error]).toEqual([403, "forbidden"]);
    expect((await invite(admin, { email: email(), role: "admin" }, org.orgId)).statusCode).toBe(201);
    expect((await invite(org, { email: email(), role: "owner" })).statusCode).toBe(201);
  });
});

describe("public routes", () => {
  it("shows what the link offers, in any state", async () => {
    const admin = await newOwner("Preview Org");
    const address = email();
    const inv = (await invite(admin, { email: address, role: "member" })).json();
    const res = await call("GET", `/api/invitations/${tokenOf(inv.link)}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      organization: { name: "Preview Org" },
      invited_by: { name: "Olive Owner" },
      email: address,
      role: "member",
      state: "pending",
      expires_at: inv.expires_at,
    });
    expect((await call("GET", `/api/invitations/pip_inv_${"x".repeat(43)}`)).statusCode).toBe(404);
    expect((await call("GET", "/api/invitations/not-a-token")).statusCode).toBe(404);
  });

  it("accepting joins the invited organization only, active, and verifies the e-mail", async () => {
    const admin = await newOwner("Joined Org");
    const invitee = await newOwner("Invitee's own");
    const inv = (await invite(admin, { email: invitee.email, role: "admin" })).json();
    const res = await call("POST", `/api/invitations/${tokenOf(inv.link)}/accept`, invitee.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().memberships).toEqual([
      expect.objectContaining({ organization: expect.objectContaining({ name: "Invitee's own" }) }),
      expect.objectContaining({
        organization: expect.objectContaining({ id: admin.orgId, name: "Joined Org" }),
        role: "admin",
        status: "active",
      }),
    ]);
    const [user] = await owner`select email_verified from users where id = ${invitee.userId}`;
    expect(user?.email_verified).toBe(true);
    const [row] = await owner`select status, responded_at from invitations where id = ${inv.id}`;
    expect(row?.status).toBe("accepted");
    expect(row?.responded_at).not.toBeNull();

    // Reused link.
    const again = await call("POST", `/api/invitations/${tokenOf(inv.link)}/accept`, invitee.cookie);
    expect(again.statusCode).toBe(410);
    expect(again.json().message).toBe("This invitation is accepted");
  });

  it("refuses an expired link", async () => {
    const admin = await newOwner();
    const invitee = await newOwner();
    const inv = (await invite(admin, { email: invitee.email, role: "member" })).json();
    await owner`update invitations set sent_at = now() - interval '8 days', expires_at = now() - interval '1 day'
      where id = ${inv.id}`;
    const token = tokenOf(inv.link);
    expect((await call("GET", `/api/invitations/${token}`)).json().state).toBe("expired");
    const res = await call("POST", `/api/invitations/${token}/accept`, invitee.cookie);
    expect([res.statusCode, res.json().message]).toEqual([410, "This invitation is expired"]);
    expect((await call("POST", `/api/invitations/${token}/decline`)).statusCode).toBe(410);
  });

  it("refuses a signed-in user with another e-mail, and an unsigned caller", async () => {
    const admin = await newOwner();
    const inv = (await invite(admin, { email: email(), role: "member" })).json();
    const stranger = await newOwner();
    const res = await call("POST", `/api/invitations/${tokenOf(inv.link)}/accept`, stranger.cookie);
    expect([res.statusCode, res.json().error]).toEqual([403, "email_mismatch"]);
    expect((await call("POST", `/api/invitations/${tokenOf(inv.link)}/accept`)).statusCode).toBe(401);
    const [row] = await owner`select status from invitations where id = ${inv.id}`;
    expect(row?.status).toBe("pending");
    expect(
      await owner`select 1 from organization_members where user_id = ${stranger.userId}
      and organization_id = ${admin.orgId}`,
    ).toHaveLength(0);
  });

  it("declines; the link is then refused", async () => {
    const admin = await newOwner();
    const invitee = await newOwner();
    const inv = (await invite(admin, { email: invitee.email, role: "member" })).json();
    const token = tokenOf(inv.link);
    expect((await call("POST", `/api/invitations/${token}/decline`)).statusCode).toBe(204);
    expect((await call("GET", `/api/invitations/${token}`)).json().state).toBe("declined");
    expect((await call("POST", `/api/invitations/${token}/accept`, invitee.cookie)).statusCode).toBe(410);
    expect((await call("POST", `/api/invitations/${token}/decline`)).statusCode).toBe(410);
  });
});

describe("sign-up with an invitation token (OQ-055)", () => {
  function signUp(body: object) {
    return app.inject({
      method: "POST",
      url: "/api/auth/sign-up",
      payload: { name: "Ivy Invitee", password: PASSWORD, ...body },
    });
  }

  it("joins the inviting organization and creates none", async () => {
    const admin = await newOwner("Inviting Org");
    const address = email();
    const inv = (await invite(admin, { email: address, role: "member" })).json();
    const [{ count: before }] = (await owner`select count(*)::int as count from organizations`) as [
      { count: number },
    ];
    const res = await signUp({ email: address, invitation_token: tokenOf(inv.link) });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      user: { email: address },
      memberships: [
        { organization: { id: admin.orgId, name: "Inviting Org" }, role: "member", status: "active" },
      ],
    });
    expect(res.json().memberships).toHaveLength(1);
    expect(sessionCookie(res)).toBeDefined();
    const [{ count: after }] = (await owner`select count(*)::int as count from organizations`) as [
      { count: number },
    ];
    expect(after).toBe(before);
    const [user] = await owner`select email_verified from users where email = ${address}`;
    expect(user?.email_verified).toBe(true);
    const [row] = await owner`select status from invitations where id = ${inv.id}`;
    expect(row?.status).toBe("accepted");
  });

  it("refuses another e-mail, a used link, and an unknown token, creating no user", async () => {
    const admin = await newOwner();
    const address = email();
    const inv = (await invite(admin, { email: address, role: "member" })).json();
    const token = tokenOf(inv.link);

    const other = email();
    const mismatch = await signUp({ email: other, invitation_token: token });
    expect([mismatch.statusCode, mismatch.json().error]).toEqual([403, "email_mismatch"]);
    expect(await owner`select 1 from users where email = ${other}`).toHaveLength(0);

    expect((await signUp({ email: address, invitation_token: token })).statusCode).toBe(201);
    const reused = await signUp({ email: email(), invitation_token: token });
    expect([reused.statusCode, reused.json().error]).toEqual([410, "invitation_unavailable"]);

    const unknown = await signUp({ email: email(), invitation_token: `pip_inv_${"y".repeat(43)}` });
    expect([unknown.statusCode, unknown.json().error]).toEqual([404, "not_found"]);
  });

  it("refuses an invited e-mail that already has an account", async () => {
    const admin = await newOwner();
    const existing = await newOwner();
    const inv = (await invite(admin, { email: existing.email, role: "member" })).json();
    const res = await signUp({ email: existing.email, invitation_token: tokenOf(inv.link) });
    expect([res.statusCode, res.json().error]).toEqual([409, "email_taken"]);
    const [row] = await owner`select status from invitations where id = ${inv.id}`;
    expect(row?.status).toBe("pending");
  });

  it("needs exactly one of organization_name and invitation_token", async () => {
    expect((await signUp({ email: email() })).statusCode).toBe(400);
    const both = await signUp({ email: email(), organization_name: "X", invitation_token: "x" });
    expect([both.statusCode, both.json().error]).toEqual([400, "validation_failed"]);
  });
});
