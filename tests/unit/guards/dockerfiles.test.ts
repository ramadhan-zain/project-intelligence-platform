// Guard: every service image is multi-stage, runs as a non-root user and has a HEALTHCHECK, on the Node
// release CI uses (T-110, NFR-12). The CI `images` job builds them and waits for the healthchecks.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SERVICES = ["api", "worker", "mcp", "web"] as const;
const nodeVersion = readFileSync(".node-version", "utf8").trim();

const lines = (service: string) => readFileSync(`apps/${service}/Dockerfile`, "utf8").split("\n");

/** The instructions of the last stage, the image that ships. */
function finalStage(service: string): string[] {
  const all = lines(service);
  const from = all.findLastIndex((l) => l.startsWith("FROM "));
  return all.slice(from);
}

describe.each(SERVICES)("apps/%s/Dockerfile", (service) => {
  it("builds in a separate stage from the one it ships", () => {
    expect(lines(service).filter((l) => l.startsWith("FROM ")).length).toBeGreaterThan(1);
    expect(finalStage(service)[0]).toMatch(/ AS runtime$/);
  });

  it("ships as a non-root user", () => {
    const users = finalStage(service).filter((l) => l.startsWith("USER "));
    expect(users.at(-1)).toBe("USER node");
  });

  it("has a HEALTHCHECK", () => {
    expect(finalStage(service).some((l) => l.startsWith("HEALTHCHECK "))).toBe(true);
  });

  it("uses the Node release of .node-version (major.minor)", () => {
    const tags = lines(service)
      .filter((l) => l.startsWith("FROM node:"))
      .map((l) => l.split(/\s+/)[1]);
    expect(tags.length).toBeGreaterThan(0);
    const minor = nodeVersion.split(".").slice(0, 2).join(".");
    for (const tag of tags) expect(tag).toBe(`node:${minor}-alpine`);
  });
});
