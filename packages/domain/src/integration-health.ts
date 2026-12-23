// Integration health (T-054, FR-3.19, OQ-133). Derived from the integration's status, sync mode and latest run,
// never stored. Deterministic: `now` is passed in. The values match `INTEGRATION_HEALTH` and
// `INTEGRATION_HEALTH_REASONS` in `@pip/contracts`.

export const INTEGRATION_HEALTH = ["ok", "degraded", "down"] as const;
export type IntegrationHealth = (typeof INTEGRATION_HEALTH)[number];

export const HEALTH_REASONS = [
  "integration_error",
  "last_run_failed",
  "diagnostic_errors",
  "never_synced",
  "stale",
] as const;
export type HealthReason = (typeof HEALTH_REASONS)[number];

/** A pulling integration with no run finished within this window is `stale` (OQ-133). */
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

export interface HealthInput {
  /** `pending`, `active`, `paused` or `error`. */
  status: string;
  /** `push`, `pull` or `hybrid`; only the last two are expected to run pull syncs. */
  syncMode: string;
  /** The latest run, if any. */
  latestRun: { result: "succeeded" | "failed"; finishedAt: Date; errorDiagnostics: number } | null;
  now: Date;
}

export interface HealthAssessment {
  health: IntegrationHealth;
  paused: boolean;
  /** Every reason that applies, most severe first; empty when `ok`. */
  reasons: HealthReason[];
}

const DOWN: readonly HealthReason[] = ["integration_error", "last_run_failed"];

export function assessIntegrationHealth(input: HealthInput): HealthAssessment {
  const paused = input.status === "paused";
  const pulls = input.syncMode === "pull" || input.syncMode === "hybrid";
  const run = input.latestRun;
  const reasons: HealthReason[] = [];

  if (input.status === "error") reasons.push("integration_error");
  if (run?.result === "failed") reasons.push("last_run_failed");
  if (run?.result === "succeeded" && run.errorDiagnostics > 0) reasons.push("diagnostic_errors");
  if (pulls && !paused) {
    if (!run) reasons.push("never_synced");
    else if (input.now.getTime() - run.finishedAt.getTime() > STALE_AFTER_MS) reasons.push("stale");
  }

  const health: IntegrationHealth = reasons.some((r) => DOWN.includes(r))
    ? "down"
    : reasons.length > 0
      ? "degraded"
      : "ok";
  return { health, paused, reasons };
}
