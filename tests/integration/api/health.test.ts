// /health against real PostgreSQL and Redis from infra/docker-compose.test.yml (make test-integration).

import { readFileSync } from "node:fs";
import { buildServer } from "@pip/api/server";
import { createSql, pingDatabase } from "@pip/db";
import { Redis } from "ioredis";
import { afterAll, describe, expect, it } from "vitest";

const sql = createSql(
  process.env.TEST_DATABASE_URL ?? "postgres://pip_test:pip_test@localhost:55432/pip_test",
);
const redis = new Redis(process.env.TEST_REDIS_URL ?? "redis://localhost:56379", { maxRetriesPerRequest: 1 });

/** One version for the repository (D-003): the root manifest's. */
const ROOT_VERSION = (
  JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }
).version;

afterAll(async () => {
  await sql.end({ timeout: 5 });
  redis.disconnect();
});

describe("GET /health", () => {
  it("reports every dependency up and the release version", async () => {
    const app = buildServer({
      checks: {
        postgres: () => pingDatabase(sql),
        redis: async () => (await redis.ping()) === "PONG",
      },
    });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-release-version"]).toBe(ROOT_VERSION);
    expect(res.json().version).toBe(ROOT_VERSION);
    expect(res.json()).toMatchObject({ status: "ok", dependencies: { postgres: "up", redis: "up" } });
    await app.close();
  });

  it("answers 503 when a dependency is down", async () => {
    const app = buildServer({ checks: { postgres: async () => false } });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ status: "down", dependencies: { postgres: "down" } });
    await app.close();
  });

  it("marks a dependency whose check throws or hangs as down, the others up", async () => {
    const app = buildServer({
      checks: {
        postgres: () => pingDatabase(sql),
        redis: async () => {
          throw new Error("connection refused");
        },
        mailer: () => new Promise<boolean>(() => {}),
      },
    });
    const started = Date.now();
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(res.statusCode).toBe(503);
    expect(res.headers["x-release-version"]).toBe(ROOT_VERSION);
    expect(res.json()).toMatchObject({
      status: "down",
      dependencies: { postgres: "up", redis: "down", mailer: "down" },
    });
    await app.close();
  });

  it("reuses a result for a few seconds, so probes cannot overload a dependency", async () => {
    let calls = 0;
    const app = buildServer({
      checks: {
        postgres: async () => {
          calls += 1;
          return true;
        },
      },
    });
    for (let i = 0; i < 5; i += 1) {
      expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    }
    expect(calls).toBe(1);
    await app.close();
  });
});
