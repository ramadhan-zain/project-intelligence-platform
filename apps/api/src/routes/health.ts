// GET /health (T-112, Gate 7): per-dependency status and the release version in `X-Release-Version`. Results are
// cached briefly so probes cannot overload the database. A check that fails, throws or does not answer in time
// marks its dependency `down`, and the service answers 503.
import { type HealthResponse, healthRoute, RELEASE_VERSION_HEADER } from "@pip/contracts";
import type { FastifyInstance } from "fastify";
import { registerRoute } from "../routes.js";

export type DependencyCheck = () => Promise<boolean>;

export interface HealthDeps {
  /** Named dependency checks, e.g. { postgres, redis }. */
  checks: Record<string, DependencyCheck>;
  version: string;
  /** How long a result is reused; default 2 s. */
  cacheMs?: number;
  /** How long one check may take before it counts as down; default 1.5 s. */
  timeoutMs?: number;
}

/** True only when the check answers true in time; false on false, an error or a timeout. */
async function runCheck(check: DependencyCheck, timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([check().catch(() => false), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function registerHealthRoute(app: FastifyInstance, deps: HealthDeps): void {
  const cacheMs = deps.cacheMs ?? 2_000;
  const timeoutMs = deps.timeoutMs ?? 1_500;
  let cached: { at: number; body: HealthResponse } | undefined;

  registerRoute(app, healthRoute, async ({ reply }) => {
    if (!cached || Date.now() - cached.at > cacheMs) {
      const entries = await Promise.all(
        Object.entries(deps.checks).map(
          async ([name, check]) => [name, (await runCheck(check, timeoutMs)) ? "up" : "down"] as const,
        ),
      );
      const allUp = entries.every(([, s]) => s === "up");
      cached = {
        at: Date.now(),
        body: {
          status: allUp ? "ok" : "down",
          service: "api",
          version: deps.version,
          dependencies: Object.fromEntries(entries),
        },
      };
    }
    reply.header(RELEASE_VERSION_HEADER, deps.version);
    reply.code(cached.body.status === "ok" ? 200 : 503);
    return cached.body;
  });
}
