// Adapter version compatibility (T-057; FR-3.18, FR-3.21; adapter-contract.md §Compatibility, OQ-123). Intake
// refuses an event from a platform-distributed adapter whose `source.adapter_version` this platform version does
// not accept, with an issue at `source.adapter_version` that names the supported range.
/**
 * Version of the built-in adapters the worker runs (Markdown tasks, documentation, decisions; FR-3.18, OQ-134).
 * Each sync run records it and sets the integration's `adapter_version` to it. Raise it when their output changes.
 */
export const BUILT_IN_ADAPTER_VERSION = "1.0.0";

/** The adapter versions a platform-distributed adapter may send with (`>= min`, `< below`). */
export interface AdapterVersionRange {
  min: string;
  below: string;
}

/**
 * Adapters the platform distributes, by `source.name`, and the versions this platform version accepts. Other
 * adapters (custom scripts, third parties) version themselves independently: they are accepted on the
 * `schema_version` they send alone (adapter-contract.md §Compatibility).
 */
export const ADAPTER_COMPATIBILITY: Readonly<Record<string, AdapterVersionRange>> = {
  /** The repository-side CLI and Claude Code hooks (T-049), released with the platform. */
  "pip-sync": { min: "0.1.0", below: "1.0.0" },
};

/** Why an adapter version is refused, or `undefined` when it is accepted. */
export function adapterVersionProblem(
  name: string,
  version: string | undefined,
  table: Readonly<Record<string, AdapterVersionRange>> = ADAPTER_COMPATIBILITY,
): string | undefined {
  const range = Object.hasOwn(table, name) ? table[name] : undefined;
  if (!range) return undefined;
  const supported = `supported: >= ${range.min} and < ${range.below}`;
  // Without a version there is nothing to compare: the payload version decides (rule 1).
  if (version === undefined) return undefined;
  if (compareVersions(version, range.min) < 0 || compareVersions(version, range.below) >= 0) {
    return `${name} ${version} is not supported by this platform version (${supported}); upgrade the adapter`;
  }
  return undefined;
}

/** Semantic version order (major, minor, patch; a pre-release sorts before its release; build ignored). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core = "", pre] = (v.split("+")[0] ?? "").split(/-(.*)/s);
    return { parts: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    const diff = (x.parts[i] ?? 0) - (y.parts[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === undefined) return 1;
  if (y.pre === undefined) return -1;
  return x.pre < y.pre ? -1 : 1;
}
