// A signed-in owner of a git world's organization, for the task Git routes (T-043, T-044): its own API server with
// sessions, and tasks of the world's integrations stored as a sync would store them.
import { randomBytes, randomUUID } from "node:crypto";
import { type AuthConfig, buildServer, CaptureMailer } from "@pip/api/server";
import { createDatabase, createSql } from "@pip/db";
import type { FastifyInstance } from "fastify";
import { TEST_APP_URL } from "../urls.js";
import type { GitWorld } from "./git-world.js";

export interface GitApi {
  userId: string;
  call(
    method: "GET" | "POST" | "DELETE",
    url: string,
    payload?: object,
  ): Promise<Awaited<ReturnType<FastifyInstance["inject"]>>>;
  close(): Promise<void>;
}

export async function signInOwner(world: GitWorld): Promise<GitApi> {
  const appSql = createSql(TEST_APP_URL);
  const { db } = createDatabase(appSql);
  const config: AuthConfig = {
    secret: randomBytes(32).toString("hex"),
    publicUrl: "http://localhost:3000",
    secureCookies: false,
    rateLimit: { windowSeconds: 60, max: 1000 },
  };
  const app = buildServer({ checks: {}, auth: { db, config, mailer: new CaptureMailer({ log: () => {} }) } });
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up",
    payload: {
      name: "Gail Git",
      email: `git-${randomUUID()}@example.test`,
      password: "correct horse battery",
      organization_name: `Own ${randomUUID().slice(0, 8)}`,
    },
  });
  if (res.statusCode !== 201) throw new Error(`sign-up: ${res.statusCode} ${res.body}`);
  const userId = res.json().user.id as string;
  const cookie = res.cookies.find((c) => c.name === "pip_session")?.value as string;
  await world.owner`insert into organization_members (organization_id, user_id, role, status)
    values (${world.org}, ${userId}, 'owner', 'active')`;
  return {
    userId,
    call: (method, url, payload) =>
      app.inject({ method, url, cookies: { pip_session: cookie }, ...(payload ? { payload } : {}) }),
    async close() {
      await app.close();
      await world.owner`delete from organization_members where organization_id = ${world.org}`;
      await appSql.end({ timeout: 5 });
    },
  };
}

/** The integration of the world's repository. */
export async function integrationOf(world: GitWorld, repositoryId: string): Promise<string> {
  const [row] =
    await world.owner`select id from repository_integrations where repository_id = ${repositoryId}`;
  return row?.id as string;
}

/** Sets the integration's task id pattern as a sync of `.project-sync.yaml` does (T-043). */
export async function setPattern(world: GitWorld, repositoryId: string, pattern: string): Promise<void> {
  await world.owner`update repository_integrations
    set configuration = configuration || ${world.owner.json({ task_id_pattern: pattern })}
    where repository_id = ${repositoryId}`;
}

/** A task of the repository's integration, as synchronized from its source. */
export async function sourceTask(
  world: GitWorld,
  repositoryId: string,
  externalId: string,
  status = "in_progress",
): Promise<string> {
  const integration = await integrationOf(world, repositoryId);
  const [row] = await world.owner`insert into tasks
      (organization_id, project_id, integration_id, external_id, title, status, source_type, source_reference)
    values (${world.org}, ${world.project}, ${integration}, ${externalId}, ${externalId}, ${status},
      'repository_adapter', ${`BACKLOG.md#${externalId}`})
    returning id`;
  return row?.id as string;
}
