// External → canonical task status (T-014): FR-3.10, AC-3. Matching and fallback: OQ-102.
// The source's own value is always kept as `original_status`; an unknown value is never guessed silently.
import { TASK_STATUSES, type TaskStatus } from "./progress.js";

/** `tasks.mapping.status` of `.project-sync.yaml`: external value → canonical status. */
export type StatusMapping = Readonly<Record<string, string>>;

/** The status an unmapped value falls back to (adapter-contract.md). */
export const UNMAPPED_STATUS_FALLBACK: TaskStatus = "todo";

export interface StatusWarning {
  code: "unmapped_status";
  value: string;
  fallback: TaskStatus;
  message: string;
}

export interface MappedStatus {
  status: TaskStatus;
  original_status: string;
  /** Present when the value had no mapping and fell back (for sync diagnostics). */
  warning?: StatusWarning;
}

export class StatusMappingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StatusMappingError";
  }
}

/** Trimmed, lower case, runs of spaces and hyphens as `_` (OQ-102). */
export function normalizeStatus(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

const isCanonical = (value: string): value is TaskStatus =>
  (TASK_STATUSES as readonly string[]).includes(value);

/** A mapping ready to apply: exact and normalized keys. */
export interface CompiledStatusMapping {
  exact: ReadonlyMap<string, TaskStatus>;
  normalized: ReadonlyMap<string, TaskStatus>;
}

/**
 * Checks a stored mapping (it comes from repository files) and prepares it. Throws `StatusMappingError` for a
 * non-object, a target that is not canonical, or keys that normalize alike but map differently.
 */
export function compileStatusMapping(mapping: unknown): CompiledStatusMapping {
  const exact = new Map<string, TaskStatus>();
  const normalized = new Map<string, TaskStatus>();
  if (mapping === undefined || mapping === null) return { exact, normalized };
  if (typeof mapping !== "object" || Array.isArray(mapping)) {
    throw new StatusMappingError("status mapping must be an object");
  }
  for (const [key, target] of Object.entries(mapping)) {
    if (typeof target !== "string" || !isCanonical(target)) {
      throw new StatusMappingError(`${key}: ${String(target)} is not a canonical status`);
    }
    exact.set(key, target);
    const norm = normalizeStatus(key);
    const previous = normalized.get(norm);
    if (previous !== undefined && previous !== target) {
      throw new StatusMappingError(`${key}: maps to ${target}, but a key like it maps to ${previous}`);
    }
    normalized.set(norm, target);
  }
  return { exact, normalized };
}

/** The canonical status of an external value, with the value kept and a warning when it fell back. */
export function mapStatus(value: string, mapping: CompiledStatusMapping): MappedStatus {
  const norm = normalizeStatus(value);
  const status =
    mapping.exact.get(value) ?? mapping.normalized.get(norm) ?? (isCanonical(norm) ? norm : undefined);
  if (status !== undefined) return { status, original_status: value };
  return {
    status: UNMAPPED_STATUS_FALLBACK,
    original_status: value,
    warning: {
      code: "unmapped_status",
      value,
      fallback: UNMAPPED_STATUS_FALLBACK,
      message: `Status "${value}" has no mapping; shown as ${UNMAPPED_STATUS_FALLBACK}. Add it to tasks.mapping.status.`,
    },
  };
}
