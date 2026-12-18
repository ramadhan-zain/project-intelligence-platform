// Password reset by e-mail link (T-119, OQ-056, OQ-060, OQ-065, OQ-066) against real PostgreSQL.
import { randomBytes, randomUUID } from "node:crypto";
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
const NEW_PASSWORD = "tr0ub4dor and three";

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
const sessionCookie = (res: Res) => res.cookies.find((c) => c.name === "pip_session")?.value as string;

async function signUp(address: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up",
    payload: { name: "Rhea", email: address, password: PASSWORD, organization_name: "Reset Org" },
  });
  expect(res.statusCode).toBe(201);
  return { userId: res.json().user.id as string, cookie: sessionCookie(res) };
}

const signIn = (address: string, password: string) =>
  app.inject({ method: "POST", url: "/api/auth/sign-in", payload: { email: address, password } });
const session = (cookie: string) =>
  app.inject({ method: "GET", url: "/api/auth/session", cookies: { pip_session: cookie } });
const forgot = (address: string) =>
  app.inject({ method: "POST", url: "/api/auth/password/forgot", payload: { email: address } });
const reset = (token: string, password = NEW_PASSWORD) =>
  app.inject({ method: "POST", url: "/api/auth/password/reset", payload: { token, password } });

/** The token of the reset link in the last captured e-mail to `address`. */
function linkToken(address: string): string {
  const message = mailer.messages.findLast((m) => m.to === address);
  expect(message).toBeDefined();
  const link = /https?:\/\/\S+/.exec(message?.text ?? "")?.[0] as string;
  expect(link.startsWith(`${PUBLIC_URL}/reset-password?token=`)).toBe(true);
  return new URL(link).searchParams.get("token") as string;
}

describe("POST /api/auth/password/forgot", () => {
  it("e-mails a reset link and stores only a hash of its token", async () => {
    const address = email();
    const { userId } = await signUp(address);
    const res = await forgot(address.toUpperCase());
    expect(res.statusCode).toBe(204);
    expect(mailer.messages).toHaveLength(1);
    expect(mailer.messages[0]?.subject).toBe("Reset your password");
    const token = linkToken(address);

    const rows = await owner`select identifier, expires_at from verifications where value = ${userId}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.identifier).not.toContain(token);
    const expiresAt = rows[0]?.expires_at as Date;
    const minutes = (expiresAt.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(58);
    expect(minutes).toBeLessThanOrEqual(60);
  });

  it("answers the same for an unknown e-mail and sends nothing", async () => {
    const res = await forgot(email());
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    expect(mailer.messages).toHaveLength(0);
  });

  it("answers 204 when the mailer fails", async () => {
    const failing = buildServer({
      checks: {},
      auth: { db, config, mailer: { send: () => Promise.reject(new Error("smtp down")) } },
    });
    try {
      const address = email();
      await signUp(address);
      const res = await failing.inject({
        method: "POST",
        url: "/api/auth/password/forgot",
        payload: { email: address },
      });
      expect(res.statusCode).toBe(204);
    } finally {
      await failing.close();
    }
  });
});

describe("POST /api/auth/password/reset", () => {
  it("sets the new password and signs out every session of the user", async () => {
    const address = email();
    const first = await signUp(address);
    const second = sessionCookie(await signIn(address, PASSWORD));
    expect((await session(first.cookie)).statusCode).toBe(200);
    expect((await session(second)).statusCode).toBe(200);

    await forgot(address);
    const res = await reset(linkToken(address));
    expect(res.statusCode).toBe(204);

    expect((await session(first.cookie)).statusCode).toBe(401);
    expect((await session(second)).statusCode).toBe(401);
    expect(await owner`select 1 from sessions where user_id = ${first.userId}`).toHaveLength(0);
    expect((await signIn(address, PASSWORD)).statusCode).toBe(401);
    expect((await signIn(address, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it("works once", async () => {
    const address = email();
    await signUp(address);
    await forgot(address);
    const token = linkToken(address);
    expect((await reset(token)).statusCode).toBe(204);
    const again = await reset(token, "another password 3");
    expect(again.statusCode).toBe(400);
    expect(again.json()).toMatchObject({
      error: "validation_failed",
      issues: [{ field: "body.token", message: "invalid, used or expired" }],
    });
    expect((await signIn(address, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it("refuses a link older than one hour", async () => {
    const address = email();
    const { userId } = await signUp(address);
    await forgot(address);
    const token = linkToken(address);
    await owner`update verifications set expires_at = now() - interval '1 second' where value = ${userId}`;
    expect((await reset(token)).statusCode).toBe(400);
    expect((await signIn(address, PASSWORD)).statusCode).toBe(200);
  });

  it("refuses an unknown token and a too-short password", async () => {
    expect((await reset("not-a-real-token")).statusCode).toBe(400);
    const address = email();
    await signUp(address);
    await forgot(address);
    const short = await reset(linkToken(address), "short");
    expect([short.statusCode, short.json().issues?.[0]?.field]).toEqual([400, "body.password"]);
  });

  it("gives a user without a password a password sign-in (OQ-065)", async () => {
    const address = email();
    const { userId } = await signUp(address);
    // Stand-in for a GitHub-only user: no credential account.
    await owner`delete from accounts where user_id = ${userId} and provider_id = 'credential'`;
    await forgot(address);
    expect((await reset(linkToken(address))).statusCode).toBe(204);
    expect((await signIn(address, NEW_PASSWORD)).statusCode).toBe(200);
  });
});
