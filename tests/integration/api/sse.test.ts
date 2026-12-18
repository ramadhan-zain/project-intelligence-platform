// SSE stream of project changes (T-038, FR-9.10, FR-9.13, FR-9.14, NFR-17, OQ-081–OQ-085) against real
// PostgreSQL LISTEN/NOTIFY and a listening server: delivery on commit, filtering by permission, and revocation
// mid-stream. The worker's event processor is not written yet (T-051); a system transaction stands in for it.
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { type AuthConfig, buildServer, CaptureMailer } from "@pip/api/server";
import type { ProjectChangeNotice } from "@pip/contracts";
import {
  createDatabase,
  createDocument,
  createSql,
  createTask,
  notifyProjectChange,
  withTenant,
} from "@pip/db";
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
const HEARTBEAT_MS = 150;

let app: FastifyInstance;
let base: string;
const clients: SseClient[] = [];

beforeAll(async () => {
  await owner`delete from auth_rate_limits`;
  app = buildServer({
    checks: {},
    auth: { db, config, mailer: new CaptureMailer({ log: () => {} }) },
    realtime: { sql: appSql, heartbeatMs: HEARTBEAT_MS },
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const c of clients) c.close();
  await app.close();
  await appSql.end({ timeout: 5 });
  await owner.end({ timeout: 5 });
});

interface Message {
  event: string;
  data: Record<string, unknown>;
}

/** Reads an SSE response: messages, comment lines, and whether the server ended it. */
class SseClient {
  readonly messages: Message[] = [];
  readonly comments: string[] = [];
  ended = false;
  private waiters: (() => void)[] = [];

  constructor(
    readonly res: Response,
    private readonly abort: AbortController,
  ) {
    void this.pump();
  }

  private async pump(): Promise<void> {
    const reader = (this.res.body as ReadableStream<Uint8Array>)
      .pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>)
      .getReader();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        for (let i = buffer.indexOf("\n\n"); i >= 0; i = buffer.indexOf("\n\n")) {
          this.parse(buffer.slice(0, i));
          buffer = buffer.slice(i + 2);
        }
      }
    } catch {
      // aborted by the test
    }
    this.ended = true;
    this.wake();
  }

  private parse(block: string): void {
    let event: string | undefined;
    let data = "";
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) this.comments.push(line.slice(1).trim());
      else if (line.startsWith("event: ")) event = line.slice(7);
      else if (line.startsWith("data: ")) data += line.slice(6);
    }
    if (event) this.messages.push({ event, data: JSON.parse(data) });
    this.wake();
  }

  private wake(): void {
    for (const w of this.waiters.splice(0)) w();
  }

  /** Waits until `done()` holds or `ms` pass; returns whether it holds. */
  async until(done: () => boolean, ms = 2_000): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (!done()) {
      const left = deadline - Date.now();
      if (left <= 0) return false;
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, Math.min(left, 100));
      });
    }
    return true;
  }

  close(): void {
    this.abort.abort();
  }
}

async function open(cookie: string | null, projectId: string): Promise<Response> {
  return fetch(`${base}/api/events/stream?project_id=${projectId}`, {
    headers: cookie ? { cookie: `pip_session=${cookie}` } : {},
  });
}

async function subscribe(account: Account, projectId: string): Promise<SseClient> {
  const abort = new AbortController();
  const res = await fetch(`${base}/api/events/stream?project_id=${projectId}`, {
    headers: { cookie: `pip_session=${account.cookie}` },
    signal: abort.signal,
  });
  expect(res.status).toBe(200);
  const client = new SseClient(res, abort);
  clients.push(client);
  // The first comment is written once the subscription is in place.
  expect(await client.until(() => client.comments.includes("connected"))).toBe(true);
  return client;
}

type Res = Awaited<ReturnType<FastifyInstance["inject"]>>;
const sessionCookie = (res: Res) => res.cookies.find((c) => c.name === "pip_session")?.value;

interface Account {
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
      password: PASSWORD,
      organization_name: `Own ${randomUUID().slice(0, 8)}`,
    },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json();
  return {
    userId: body.user.id,
    orgId: body.memberships[0].organization.id,
    cookie: sessionCookie(res) as string,
  };
}

async function join(account: Account, orgId: string, role = "member"): Promise<void> {
  await owner`insert into organization_members (organization_id, user_id, role, status)
    values (${orgId}, ${account.userId}, ${role}, 'active')`;
}

async function addToProject(account: Account, orgId: string, projectId: string, role: string): Promise<void> {
  await owner`insert into project_members (organization_id, project_id, user_id, role)
    values (${orgId}, ${projectId}, ${account.userId}, ${role})`;
}

async function createProject(
  by: Account,
  visibility: "organization" | "members" = "members",
): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/projects",
    cookies: { pip_session: by.cookie },
    payload: { organization_id: by.orgId, name: `P ${randomUUID().slice(0, 6)}`, visibility },
  });
  expect(res.statusCode).toBe(201);
  return res.json().id;
}

function notice(projectId: string, overrides: Partial<ProjectChangeNotice> = {}): ProjectChangeNotice {
  return {
    type: "task.changed",
    entity_type: "task",
    entity_id: randomUUID(),
    project_id: projectId,
    change: "updated",
    occurred_at: new Date().toISOString(),
    ...overrides,
  } as ProjectChangeNotice;
}

/** A system transaction of the organization, as the worker runs one (no user). */
const asWorker = <T>(orgId: string, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, { orgId }, fn);

/** Sends a marker change and waits for it: every change committed before it has been handled by then. */
async function flush(client: SseClient, orgId: string, projectId: string): Promise<void> {
  const marker = notice(projectId, { entity_id: `marker-${randomUUID()}` });
  await asWorker(orgId, (tx) => notifyProjectChange(tx, marker));
  expect(await client.until(() => client.messages.some((m) => m.data.entity_id === marker.entity_id))).toBe(
    true,
  );
}

const changeIds = (client: SseClient) =>
  client.messages.map((m) => m.data.entity_id).filter((id) => !String(id).startsWith("marker-"));

describe("delivery (FR-9.10, FR-9.13)", () => {
  it("streams a change committed by a worker transaction within 2 s", async () => {
    const o = await signUp("Owner");
    const projectId = await createProject(o);
    const client = await subscribe(o, projectId);
    expect(client.res.headers.get("content-type")).toMatch(/^text\/event-stream/);

    const started = Date.now();
    const task = await asWorker(o.orgId, async (tx) => {
      const created = await createTask(tx, { organizationId: o.orgId, projectId, title: "Wire the hub" });
      await notifyProjectChange(tx, notice(projectId, { entity_id: created.id, change: "created" }));
      return created;
    });
    expect(await client.until(() => client.messages.length === 1)).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);

    const [message] = client.messages;
    expect(message?.event).toBe("task.changed");
    expect(message?.data).toEqual({
      entity_type: "task",
      entity_id: task.id,
      project_id: projectId,
      change: "created",
      occurred_at: expect.any(String),
    });
  });

  it("sends nothing for a rolled-back transaction", async () => {
    const o = await signUp("Owner");
    const projectId = await createProject(o);
    const client = await subscribe(o, projectId);

    await expect(
      asWorker(o.orgId, async (tx) => {
        await notifyProjectChange(tx, notice(projectId));
        throw new Error("roll back");
      }),
    ).rejects.toThrow("roll back");
    await flush(client, o.orgId, projectId);
    expect(changeIds(client)).toEqual([]);
  });

  it("keeps the connection alive with heartbeat comments", async () => {
    const o = await signUp("Owner");
    const client = await subscribe(o, await createProject(o));
    expect(await client.until(() => client.comments.filter((c) => c === "heartbeat").length >= 2)).toBe(true);
    expect(client.ended).toBe(false);
  });

  it("refuses a notification for a project outside the transaction's organization", async () => {
    const a = await signUp("A");
    const b = await signUp("B");
    const projectOfB = await createProject(b);
    await expect(asWorker(a.orgId, (tx) => notifyProjectChange(tx, notice(projectOfB)))).rejects.toThrow(
      /not in the current organization/,
    );
  });

  it("refuses a notice whose entity type does not match its change type", async () => {
    const o = await signUp("Owner");
    const projectId = await createProject(o);
    await expect(
      asWorker(o.orgId, (tx) => notifyProjectChange(tx, notice(projectId, { entity_type: "document" }))),
    ).rejects.toThrow();
  });
});

describe("who may subscribe (FR-9.14)", () => {
  it("answers 401 without a session and 400 without a valid project_id", async () => {
    const o = await signUp("Owner");
    const projectId = await createProject(o);
    expect((await open(null, projectId)).status).toBe(401);
    const bad = await open(o.cookie, "not-a-uuid");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe("validation_failed");
  });

  it("answers 404 to another organization and to a member outside a members-only project", async () => {
    const o = await signUp("Owner");
    const projectId = await createProject(o, "members");
    const outsider = await signUp("Outsider");
    const member = await signUp("Member");
    await join(member, o.orgId);

    for (const who of [outsider, member]) {
      const res = await open(who.cookie, projectId);
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: string }).error).toBe("not_found");
    }
    expect((await open(o.cookie, randomUUID())).status).toBe(404);
  });

  it("never sends another project's changes", async () => {
    const o = await signUp("Owner");
    const mine = await createProject(o);
    const other = await createProject(o);
    const elsewhere = await signUp("Elsewhere");
    const theirs = await createProject(elsewhere);
    const client = await subscribe(o, mine);

    await asWorker(o.orgId, (tx) => notifyProjectChange(tx, notice(other)));
    await asWorker(elsewhere.orgId, (tx) => notifyProjectChange(tx, notice(theirs)));
    await flush(client, o.orgId, mine);
    expect(changeIds(client)).toEqual([]);
  });

  it("sends a private document's change only to its author (OQ-085)", async () => {
    const o = await signUp("Owner");
    const projectId = await createProject(o, "organization");
    const author = await signUp("Author");
    const reader = await signUp("Reader");
    await join(author, o.orgId);
    await join(reader, o.orgId);
    await addToProject(author, o.orgId, projectId, "developer");

    const doc = await withTenant(db, { orgId: o.orgId, userId: author.userId }, (tx) =>
      createDocument(tx, {
        organizationId: o.orgId,
        projectId,
        title: "Draft",
        visibility: "private",
        createdBy: author.userId,
      }),
    );
    const authorStream = await subscribe(author, projectId);
    const readerStream = await subscribe(reader, projectId);

    const published = notice(projectId, {
      type: "document.published",
      entity_type: "document",
      entity_id: doc.id,
    });
    await asWorker(o.orgId, (tx) => notifyProjectChange(tx, published));
    await flush(authorStream, o.orgId, projectId);
    await flush(readerStream, o.orgId, projectId);

    expect(changeIds(authorStream)).toEqual([doc.id]);
    expect(changeIds(readerStream)).toEqual([]);
    expect(readerStream.ended).toBe(false);
  });
});

describe("revocation without reconnect (NFR-17, OQ-083)", () => {
  async function memberStream() {
    const o = await signUp("Owner");
    const projectId = await createProject(o, "members");
    const dev = await signUp("Developer");
    await join(dev, o.orgId);
    await addToProject(dev, o.orgId, projectId, "developer");
    const client = await subscribe(dev, projectId);
    await flush(client, o.orgId, projectId);
    return { o, dev, projectId, client };
  }

  async function expectEndedWithout(client: SseClient, orgId: string, projectId: string) {
    const change = notice(projectId);
    await asWorker(orgId, (tx) => notifyProjectChange(tx, change));
    expect(await client.until(() => client.ended)).toBe(true);
    expect(client.messages.map((m) => m.data.entity_id)).not.toContain(change.entity_id);
  }

  it("stops delivery once the project membership is removed", async () => {
    const { o, dev, projectId, client } = await memberStream();
    await owner`delete from project_members where project_id = ${projectId} and user_id = ${dev.userId}`;
    await expectEndedWithout(client, o.orgId, projectId);
    expect((await open(dev.cookie, projectId)).status).toBe(404);
  });

  it("stops delivery once the organization membership is suspended", async () => {
    const { o, dev, projectId, client } = await memberStream();
    await owner`update organization_members set status = 'suspended'
      where organization_id = ${o.orgId} and user_id = ${dev.userId}`;
    await expectEndedWithout(client, o.orgId, projectId);
  });

  it("stops delivery once the session is signed out", async () => {
    const { o, dev, projectId, client } = await memberStream();
    const out = await app.inject({
      method: "POST",
      url: "/api/auth/sign-out",
      cookies: { pip_session: dev.cookie },
    });
    expect(out.statusCode).toBeLessThan(300);
    await expectEndedWithout(client, o.orgId, projectId);
    expect((await open(dev.cookie, projectId)).status).toBe(401);
  });
});
