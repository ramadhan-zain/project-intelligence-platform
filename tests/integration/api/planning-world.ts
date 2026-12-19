// Shared setup of the milestone, schedule and progress tests (T-117): a server against the test database and an
// organization with a `members` project (owner, manager, developer, viewer) plus a stranger.
import { randomBytes, randomUUID } from "node:crypto";
import { type AuthConfig, buildServer, CaptureMailer } from "@pip/api/server";
import { createDatabase, createSql } from "@pip/db";
import type { FastifyInstance } from "fastify";
import { expect } from "vitest";
import { TEST_APP_URL, TEST_OWNER_URL } from "../urls.js";

export const owner = createSql(TEST_OWNER_URL);
const appSql = createSql(TEST_APP_URL);
const { db } = createDatabase(appSql);

const config: AuthConfig = {
  secret: randomBytes(32).toString("hex"),
  publicUrl: "http://localhost:3000",
  secureCookies: false,
  rateLimit: { windowSeconds: 60, max: 1000 },
};

let app: FastifyInstance;

export async function startServer(): Promise<void> {
  await owner`delete from auth_rate_limits`;
  app = buildServer({
    checks: {},
    logger: process.env.TEST_API_LOG === "1",
    auth: { db, config, mailer: new CaptureMailer({ log: () => {} }) },
  });
}

export async function stopServer(): Promise<void> {
  await app.close();
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
}

export interface Account {
  userId: string;
  orgId: string;
  cookie: string;
}

async function signUp(name: string): Promise<Account> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up",
    payload: {
      name,
      email: `user-${randomUUID()}@example.test`,
      password: "correct horse battery",
      organization_name: `Own ${randomUUID().slice(0, 8)}`,
    },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json();
  const cookie = res.cookies.find((c) => c.name === "pip_session")?.value as string;
  return { userId: body.user.id, orgId: body.memberships[0].organization.id, cookie };
}

type Res = Awaited<ReturnType<FastifyInstance["inject"]>>;

export function call(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  cookie?: string,
  payload?: object,
  headers: Record<string, string> = {},
): Promise<Res> {
  return app.inject({
    method,
    url,
    headers,
    ...(cookie ? { cookies: { pip_session: cookie } } : {}),
    ...(payload ? { payload } : {}),
  });
}

export async function ok<T = Record<string, unknown>>(
  res: ReturnType<typeof call>,
  status = 200,
): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return r.json() as T;
}

export async function world() {
  const o = await signUp("Olive Owner");
  const orgId = o.orgId;
  const [mgr, dev, viewer, stranger] = await Promise.all([
    signUp("Mia Manager"),
    signUp("Dev Developer"),
    signUp("Vic Viewer"),
    signUp("Sam Stranger"),
  ]);
  for (const who of [mgr, dev, viewer]) {
    await owner`insert into organization_members (organization_id, user_id, role, status)
      values (${orgId}, ${who.userId}, 'member', 'active')`;
  }
  const project = await ok<{ id: string; version: number }>(
    call("POST", "/api/projects", o.cookie, {
      organization_id: orgId,
      name: "Apollo",
      visibility: "members",
    }),
    201,
  );
  for (const [who, role] of [
    [mgr, "manager"],
    [dev, "developer"],
    [viewer, "viewer"],
  ] as const) {
    await owner`insert into project_members (organization_id, project_id, user_id, role)
      values (${orgId}, ${project.id}, ${who.userId}, ${role})`;
  }
  const base = `/api/projects/${project.id}`;
  return { o, mgr, dev, viewer, stranger, orgId, projectId: project.id, base };
}

export type World = Awaited<ReturnType<typeof world>>;

/** Creates a platform task and returns it. */
export async function task(w: World, body: object) {
  return ok<{ id: string; version: number }>(
    call("POST", `${w.base}/tasks`, w.dev.cookie, { title: "Task", ...body }),
    201,
  );
}

/** Moves a task through `statuses`, one PATCH each. */
export async function move(w: World, t: { id: string; version: number }, ...statuses: string[]) {
  let version = t.version;
  for (const status of statuses) {
    const res = await ok<{ version: number }>(
      call("PATCH", `/api/tasks/${t.id}`, w.dev.cookie, { status }, { "if-match": String(version) }),
    );
    version = res.version;
  }
  return { ...t, version };
}
