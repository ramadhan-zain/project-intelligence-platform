// Retention periods from configuration, defaults from OQ-023 (T-056, NFR-14, OQ-135).
import {
  AUDIT_DAYS_FLOOR,
  RETENTION_DEFAULTS,
  RETENTION_SCHEDULE,
  retentionConfig,
  retentionCutoffs,
} from "@pip/worker/jobs/retention";
import { describe, expect, it } from "vitest";

describe("retentionConfig", () => {
  it("defaults to OQ-023: payloads 180 days, audit 2 years; sync runs 180 days; not a dry run", () => {
    expect(retentionConfig({})).toEqual({
      payloadDays: 180,
      auditDays: 730,
      syncRunDays: 180,
      dryRun: false,
    });
    expect(retentionConfig({})).toEqual(RETENTION_DEFAULTS);
  });

  it("reads each period and dry-run mode from the environment", () => {
    expect(
      retentionConfig({
        RETENTION_PAYLOAD_DAYS: "90",
        RETENTION_AUDIT_DAYS: "1095",
        RETENTION_SYNC_RUN_DAYS: "30",
        RETENTION_DRY_RUN: "TRUE",
      }),
    ).toEqual({ payloadDays: 90, auditDays: 1095, syncRunDays: 30, dryRun: true });
    expect(retentionConfig({ RETENTION_PAYLOAD_DAYS: " ", RETENTION_DRY_RUN: "false" })).toEqual(
      RETENTION_DEFAULTS,
    );
  });

  it("refuses a period that is not a positive whole number of days", () => {
    for (const bad of ["0", "-5", "1.5", "six months"]) {
      expect(() => retentionConfig({ RETENTION_PAYLOAD_DAYS: bad })).toThrow(/RETENTION_PAYLOAD_DAYS/);
    }
    expect(() => retentionConfig({ RETENTION_DRY_RUN: "yes" })).toThrow(/RETENTION_DRY_RUN/);
  });

  it("refuses an audit period under the one-year floor", () => {
    expect(AUDIT_DAYS_FLOOR).toBe(365);
    expect(() => retentionConfig({ RETENTION_AUDIT_DAYS: "364" })).toThrow(/at least 365/);
    expect(retentionConfig({ RETENTION_AUDIT_DAYS: "365" }).auditDays).toBe(365);
  });
});

describe("retentionCutoffs", () => {
  it("counts each period back from now", () => {
    const now = new Date("2026-12-23T03:30:00Z");
    expect(retentionCutoffs(RETENTION_DEFAULTS, now)).toEqual({
      payloadsBefore: new Date("2026-06-26T03:30:00Z"),
      auditBefore: new Date("2024-12-23T03:30:00Z"),
      syncRunsBefore: new Date("2026-06-26T03:30:00Z"),
    });
  });

  it("runs daily at 03:30 UTC", () => {
    expect(RETENTION_SCHEDULE).toEqual({ pattern: "30 3 * * *", tz: "UTC" });
  });
});
