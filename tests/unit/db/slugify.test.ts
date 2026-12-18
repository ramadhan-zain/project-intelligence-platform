// Organization slugs made at sign-up (T-030, OQ-055).
import { slugify } from "@pip/db";
import { describe, expect, it } from "vitest";

describe("slugify", () => {
  it.each([
    ["Acme Robotics", "acme-robotics"],
    ["  Été & Co.  ", "ete-co"],
    ["___", "org"],
    ["日本", "org"],
    ["a".repeat(60), "a".repeat(48)],
    [`${"ab-".repeat(16)}cd`, "ab-".repeat(16).slice(0, 47)],
  ])("%s → %s", (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });
});
