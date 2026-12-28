// Auth settings from the environment (T-030, OQ-058): the auth rate limit stays 10 a minute unless
// AUTH_RATE_LIMIT_MAX raises it, which only the dev stack does (its browser tests sign up more often).
import { authConfigFromEnv } from "@pip/api/server";
import { describe, expect, it } from "vitest";

const base = { SESSION_SECRET: "x".repeat(32), PUBLIC_URL: "http://localhost:8088" };

describe("auth rate limit from the environment", () => {
  it("defaults to 10 requests a minute", () => {
    expect(authConfigFromEnv(base).rateLimit).toEqual({ windowSeconds: 60, max: 10 });
    expect(authConfigFromEnv({ ...base, AUTH_RATE_LIMIT_MAX: "" }).rateLimit.max).toBe(10);
  });

  it("takes AUTH_RATE_LIMIT_MAX as a whole number of at least 1", () => {
    expect(authConfigFromEnv({ ...base, AUTH_RATE_LIMIT_MAX: "1000" }).rateLimit).toEqual({
      windowSeconds: 60,
      max: 1000,
    });
    for (const bad of ["0", "-1", "2.5", "many"]) {
      expect(() => authConfigFromEnv({ ...base, AUTH_RATE_LIMIT_MAX: bad })).toThrow(/AUTH_RATE_LIMIT_MAX/);
    }
  });
});
