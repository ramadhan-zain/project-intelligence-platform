// Task association from Git activity (T-015): FR-4.6, BR-017. Link sources: OQ-010. Matching, precedence and
// manual unlinking: OQ-101. Pure: patterns and texts in, links out; resolving ids to tasks is T-043's.

/** How a link came about; the first three are naming conventions (OQ-010). */
export const LINK_SOURCES = ["manual", "adapter", "branch", "description", "message"] as const;
export type LinkSource = (typeof LINK_SOURCES)[number];
export type ConventionSource = Extract<LinkSource, "branch" | "description" | "message">;
const CONVENTION_SOURCES: ReadonlySet<LinkSource> = new Set(["branch", "description", "message"]);

/** Precedence, strongest first (OQ-101). */
const RANK: Readonly<Record<LinkSource, number>> = {
  manual: 0,
  adapter: 1,
  branch: 2,
  description: 3,
  message: 4,
};

/** One integration's id pattern (`tasks.mapping.id_pattern`, adapter-contract.md). */
export interface IdPattern {
  integrationId: string;
  /** Regular expression source, e.g. `TASK-\d+`. */
  pattern: string;
}

export interface TaskLinkRef {
  /** Integration whose task the id names (task ids are unique per integration, OQ-043). */
  integrationId: string;
  taskExternalId: string;
  source: LinkSource;
  /** A manual removal: convention never re-links this task (OQ-101). Only with `source: "manual"`. */
  suppressed?: boolean;
}

export class TaskLinkConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TaskLinkConfigError";
  }
}

export interface CompiledPattern {
  integrationId: string;
  regex: RegExp;
}

/**
 * Compiles a project's patterns. An id matches only as a whole token. A pattern that does not compile or
 * matches the empty string throws `TaskLinkConfigError`.
 */
export function compilePatterns(patterns: readonly IdPattern[]): CompiledPattern[] {
  return patterns.map(({ integrationId, pattern }) => {
    let probe: RegExp;
    try {
      probe = new RegExp(`^(?:${pattern})$`, "u");
    } catch (err) {
      throw new TaskLinkConfigError(`invalid id pattern ${pattern}: ${(err as Error).message}`);
    }
    if (probe.test("")) throw new TaskLinkConfigError(`id pattern ${pattern} matches an empty id`);
    return { integrationId, regex: new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, "gu") };
  });
}

/** The texts of one Git item: a branch name, a commit message, or a pull request's title and description. */
export type LinkText = { source: ConventionSource; text: string };

/** Every task id the texts name, once per integration and id, with the strongest convention source. */
export function extractTaskLinks(
  texts: readonly LinkText[],
  patterns: readonly CompiledPattern[],
): TaskLinkRef[] {
  const found: TaskLinkRef[] = [];
  for (const { source, text } of texts) {
    for (const { integrationId, regex } of patterns) {
      for (const match of text.matchAll(regex)) {
        found.push({ integrationId, taskExternalId: match[0], source });
      }
    }
  }
  return strongest(found);
}

/**
 * The item's links after a new extraction (OQ-101): adapter and manual links stay as they are, convention links
 * are replaced by `extracted`, a manual suppression keeps convention away, and each task keeps one link, the
 * strongest. Suppressions are kept so a later extraction still honours them.
 */
export function mergeTaskLinks(
  existing: readonly TaskLinkRef[],
  extracted: readonly TaskLinkRef[],
): TaskLinkRef[] {
  const explicit = existing.filter((l) => !CONVENTION_SOURCES.has(l.source));
  const suppressed = new Set(explicit.filter((l) => l.suppressed).map(key));
  const convention = extracted.filter((l) => CONVENTION_SOURCES.has(l.source) && !suppressed.has(key(l)));
  return strongest([...explicit, ...convention]);
}

/** The links that associate the item with a task: everything but suppressions. */
export function activeLinks(links: readonly TaskLinkRef[]): TaskLinkRef[] {
  return links.filter((l) => !l.suppressed);
}

function key(link: TaskLinkRef): string {
  return JSON.stringify([link.integrationId, link.taskExternalId]);
}

/** One link per integration and task id, the strongest source; first-seen order. */
function strongest(links: readonly TaskLinkRef[]): TaskLinkRef[] {
  const byKey = new Map<string, TaskLinkRef>();
  for (const link of links) {
    const current = byKey.get(key(link));
    if (!current || RANK[link.source] < RANK[current.source]) byKey.set(key(link), link);
  }
  return [...byKey.values()];
}
