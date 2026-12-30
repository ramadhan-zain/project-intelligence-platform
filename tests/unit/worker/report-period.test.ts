// Report periods in the organization's time zone (T-087, OQ-029, OQ-180): due from 08:00 local, the daily report
// on the previous local day, the weekly one on the previous Monday-to-Sunday week; unknown zones are UTC.
import {
  addDays,
  daysBetween,
  duePeriods,
  localDateTime,
  mondayOf,
  reportTimeZone,
  startOfLocalDay,
} from "@pip/worker/jobs/reports";
import { describe, expect, it } from "vitest";

const at = (iso: string) => new Date(iso);

describe("reportTimeZone", () => {
  it("keeps a known IANA zone and falls back to UTC otherwise", () => {
    expect(reportTimeZone("Europe/Berlin")).toBe("Europe/Berlin");
    expect(reportTimeZone("Mars/Olympus")).toBe("UTC");
    expect(reportTimeZone("")).toBe("UTC");
    expect(reportTimeZone(null)).toBe("UTC");
    expect(reportTimeZone(undefined)).toBe("UTC");
  });
});

describe("calendar helpers", () => {
  it("adds days across months and years", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
  it("finds the Monday of the ISO week", () => {
    expect(mondayOf("2026-12-30")).toBe("2026-12-28");
    expect(mondayOf("2026-12-28")).toBe("2026-12-28");
    expect(mondayOf("2027-01-03")).toBe("2026-12-28");
  });
  it("counts whole days", () => {
    expect(daysBetween("2026-12-25", "2026-12-30")).toBe(5);
    expect(daysBetween("2026-12-30", "2026-12-30")).toBe(0);
  });
  it("rejects a malformed date", () => {
    expect(() => addDays("30/12/2026", 1)).toThrow(RangeError);
  });
});

describe("startOfLocalDay", () => {
  it("is local midnight as an instant, half-hour zones included", () => {
    expect(startOfLocalDay("2026-12-30", "UTC").toISOString()).toBe("2026-12-30T00:00:00.000Z");
    expect(startOfLocalDay("2026-12-30", "Asia/Kolkata").toISOString()).toBe("2026-12-29T18:30:00.000Z");
    expect(startOfLocalDay("2026-12-30", "America/New_York").toISOString()).toBe("2026-12-30T05:00:00.000Z");
  });
  it("follows daylight saving time", () => {
    // New York moves to EDT on 2026-03-08 at 02:00 and back to EST on 2026-11-01.
    expect(startOfLocalDay("2026-03-08", "America/New_York").toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(startOfLocalDay("2026-03-09", "America/New_York").toISOString()).toBe("2026-03-09T04:00:00.000Z");
    expect(startOfLocalDay("2026-11-02", "America/New_York").toISOString()).toBe("2026-11-02T05:00:00.000Z");
  });
  it("starts a day whose midnight does not exist at its first instant", () => {
    // Santiago skips 00:00 – 01:00 on 2026-09-06.
    const start = startOfLocalDay("2026-09-06", "America/Santiago");
    expect(localDateTime(start, "America/Santiago")).toBe("2026-09-06 01:00");
  });
});

describe("duePeriods (OQ-029, OQ-180)", () => {
  it("from 08:00 local, reports on yesterday and the previous week", () => {
    const due = duePeriods(at("2026-12-30T08:00:00Z"), "UTC");
    expect(due.asOf).toBe("2026-12-30");
    expect(due.daily).toEqual({
      start: "2026-12-29",
      end: "2026-12-29",
      from: at("2026-12-29T00:00:00Z"),
      to: at("2026-12-30T00:00:00Z"),
    });
    expect(due.weekly).toEqual({
      start: "2026-12-21",
      end: "2026-12-27",
      from: at("2026-12-21T00:00:00Z"),
      to: at("2026-12-28T00:00:00Z"),
    });
  });

  it("before 08:00 local, the reports due are still those made yesterday", () => {
    const due = duePeriods(at("2026-12-30T07:59:59Z"), "UTC");
    expect(due.asOf).toBe("2026-12-29");
    expect(due.daily.start).toBe("2026-12-28");
  });

  it("on Monday before 08:00 the weekly report due is the one of the week before last", () => {
    expect(duePeriods(at("2026-12-28T07:00:00Z"), "UTC").weekly.start).toBe("2026-12-14");
    expect(duePeriods(at("2026-12-28T08:00:00Z"), "UTC").weekly.start).toBe("2026-12-21");
  });

  it("reads 08:00 in the organization's zone", () => {
    // 02:30 UTC is 08:00 in Kolkata, 21:30 the evening before in New York.
    const kolkata = duePeriods(at("2026-12-30T02:30:00Z"), "Asia/Kolkata");
    expect(kolkata.timeZone).toBe("Asia/Kolkata");
    expect(kolkata.asOf).toBe("2026-12-30");
    expect(kolkata.daily.from.toISOString()).toBe("2026-12-28T18:30:00.000Z");
    expect(duePeriods(at("2026-12-30T02:29:00Z"), "Asia/Kolkata").asOf).toBe("2026-12-29");
    expect(duePeriods(at("2026-12-30T02:30:00Z"), "America/New_York").asOf).toBe("2026-12-29");
  });

  it("an unknown zone is UTC", () => {
    expect(duePeriods(at("2026-12-30T08:00:00Z"), "Nowhere/Land")).toEqual(
      duePeriods(at("2026-12-30T08:00:00Z"), "UTC"),
    );
  });
});
