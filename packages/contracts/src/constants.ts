/** Queue names shared by api (producer) and worker (consumer). See ARCHITECTURE.md §2. */
export const QUEUES = {
  events: "events",
  sync: "sync",
  reports: "reports",
  notifications: "notifications",
  /** Organization-less housekeeping, e.g. the daily retention job (T-056); each run enters every tenant itself. */
  maintenance: "maintenance",
} as const;

/**
 * Retry policy of every queue job (FR-9.11): attempts in all, exponential backoff from `backoffMs`
 * (2 s, 4 s, 8 s, …). A job that fails the last attempt becomes a dead letter (FR-9.12).
 */
export const JOB_RETRY = { attempts: 5, backoffMs: 2_000 } as const;

/** Header carrying the running release version on /health (Gate 7, T-112). */
export const RELEASE_VERSION_HEADER = "x-release-version";
