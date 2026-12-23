// Integration health (T-054, FR-3.19, OQ-133): derived from status, sync mode and the latest run.
import { INTEGRATION_HEALTH as CONTRACT_HEALTH, INTEGRATION_HEALTH_REASONS } from "@pip/contracts";
import {
  assessIntegrationHealth,
  HEALTH_REASONS,
  type HealthInput,
  INTEGRATION_HEALTH,
  STALE_AFTER_MS,
} from "@pip/domain";
import { describe, expect, it } from "vitest";

const now = new Date("2026-12-23T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const succeeded = (finishedAt = ago(60_000), errorDiagnostics = 0) => ({
  result: "succeeded" as const,
  finishedAt,
  errorDiagnostics,
});
const input = (over: Partial<HealthInput> = {}): HealthInput => ({
  status: "active",
  syncMode: "hybrid",
  latestRun: succeeded(),
  now,
  ...over,
});

describe("assessIntegrationHealth", () => {
  it("uses the values of the REST contract", () => {
    expect([...INTEGRATION_HEALTH]).toEqual([...CONTRACT_HEALTH]);
    expect([...HEALTH_REASONS]).toEqual([...INTEGRATION_HEALTH_REASONS]);
  });

  it("is ok after a recent clean run", () => {
    expect(assessIntegrationHealth(input())).toEqual({ health: "ok", paused: false, reasons: [] });
  });

  it("is down when the integration is in error or its latest run failed", () => {
    expect(assessIntegrationHealth(input({ status: "error" }))).toMatchObject({
      health: "down",
      reasons: ["integration_error"],
    });
    const failed = { result: "failed" as const, finishedAt: ago(1000), errorDiagnostics: 0 };
    expect(assessIntegrationHealth(input({ latestRun: failed }))).toMatchObject({
      health: "down",
      reasons: ["last_run_failed"],
    });
    expect(assessIntegrationHealth(input({ status: "error", latestRun: failed })).reasons).toEqual([
      "integration_error",
      "last_run_failed",
    ]);
  });

  it("is degraded when the latest run met an error; warnings alone do not count", () => {
    expect(assessIntegrationHealth(input({ latestRun: succeeded(ago(1000), 2) }))).toMatchObject({
      health: "degraded",
      reasons: ["diagnostic_errors"],
    });
  });

  it("is degraded when a pulling integration never ran or has not run for 24 hours", () => {
    expect(assessIntegrationHealth(input({ latestRun: null }))).toMatchObject({
      health: "degraded",
      reasons: ["never_synced"],
    });
    expect(
      assessIntegrationHealth(input({ syncMode: "pull", latestRun: succeeded(ago(STALE_AFTER_MS + 1)) })),
    ).toMatchObject({ health: "degraded", reasons: ["stale"] });
    expect(assessIntegrationHealth(input({ latestRun: succeeded(ago(STALE_AFTER_MS)) })).health).toBe("ok");
  });

  it("does not expect runs from a push integration or a paused one", () => {
    expect(assessIntegrationHealth(input({ syncMode: "push", latestRun: null }))).toMatchObject({
      health: "ok",
      reasons: [],
    });
    expect(
      assessIntegrationHealth(input({ status: "paused", latestRun: succeeded(ago(STALE_AFTER_MS * 3)) })),
    ).toEqual({ health: "ok", paused: true, reasons: [] });
  });

  it("puts the most severe reason first", () => {
    const failedLongAgo = {
      result: "failed" as const,
      finishedAt: ago(STALE_AFTER_MS * 2),
      errorDiagnostics: 0,
    };
    expect(assessIntegrationHealth(input({ latestRun: failedLongAgo })).reasons).toEqual([
      "last_run_failed",
      "stale",
    ]);
  });
});
