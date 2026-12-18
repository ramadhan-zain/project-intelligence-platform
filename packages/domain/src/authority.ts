// Authority and conflict resolution (T-016): BR-002 – BR-006.
// Result vocabulary: OQ-086. Non-owning sources: OQ-087. Derived sources: OQ-088. Missing rules and new
// records: OQ-089. Per-integration overrides: OQ-090.
//
// AI summaries and insights (BR-002 "generated platform representation", "AI insights") are not envelope
// entities: they live in `generated_summaries` and never reach this resolver (ARCHITECTURE.md §4).

/** `source.type` of the envelope plus `platform`; the same values as `EVENT_SOURCE_TYPES` in `@pip/db`. */
export const SOURCE_TYPES = [
  "repository_adapter",
  "git_provider",
  "agent",
  "cli",
  "manual",
  "external_service",
  "platform",
] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

/** `entity.type` of the envelope (docs/fsd/event-envelope-contract.md). */
export const ENTITY_TYPES = [
  "task",
  "document",
  "requirement",
  "decision",
  "pull_request",
  "commit",
  "branch",
  "release",
  "qa_result",
  "approval",
  "note",
] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

/** Who owns a field: `origin` is the source the record came from; otherwise one source type. */
export type OwnerRule = "origin" | SourceType;

export interface EntityAuthority {
  /** Owner of every field not listed in `fields`. */
  default: OwnerRule;
  fields?: Readonly<Record<string, OwnerRule>>;
}

export type AuthorityTable = Readonly<Partial<Record<EntityType, EntityAuthority>>>;

/** One integration's overrides (OQ-090): `repository_integrations.configuration.authority`. */
export type AuthorityOverrides = Partial<Record<EntityType, Partial<EntityAuthority>>>;

/**
 * BR-002 / BR-004 as data. Field names are those of the canonical payloads (adapter-contract.md).
 * - task: the configured task source owns the task; planning fields the adapter does not deliver are the platform's.
 * - document: the source owns content; visibility is a sharing permission, so the platform's.
 * - requirement, qa_result, approval: approved requirement, QA and approval records live in the platform.
 * - pull_request, commit, branch, release: the Git provider.
 */
export const DEFAULT_AUTHORITY: AuthorityTable = {
  task: {
    default: "origin",
    fields: { milestone_id: "platform", start_date: "platform", due_date: "platform" },
  },
  document: { default: "origin", fields: { visibility: "platform", version: "platform" } },
  requirement: { default: "platform" },
  decision: { default: "origin" },
  pull_request: { default: "git_provider" },
  commit: { default: "git_provider" },
  branch: { default: "git_provider" },
  release: { default: "git_provider" },
  qa_result: { default: "platform" },
  approval: { default: "platform" },
  note: { default: "origin" },
};

/** Sources that are never authoritative (BR-003); nothing may hand them a field. */
const DERIVED_SOURCE_TYPES: ReadonlySet<SourceType> = new Set(["agent"]);

export class AuthorityConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthorityConfigError";
  }
}

/**
 * `table` with one integration's overrides merged in (OQ-090). The overrides come from stored JSON, so every
 * key and value is checked; an override naming a derived source as owner is refused (BR-003).
 */
export function withOverrides(table: AuthorityTable, overrides: unknown): AuthorityTable {
  if (overrides === undefined || overrides === null) return table;
  if (!isPlainObject(overrides)) throw new AuthorityConfigError("authority overrides must be an object");
  const merged: Partial<Record<EntityType, EntityAuthority>> = { ...table };
  for (const [entity, override] of Object.entries(overrides)) {
    if (!isEntityType(entity)) throw new AuthorityConfigError(`unknown entity type: ${entity}`);
    if (!isPlainObject(override)) throw new AuthorityConfigError(`${entity}: override must be an object`);
    for (const key of Object.keys(override)) {
      if (key !== "default" && key !== "fields")
        throw new AuthorityConfigError(`${entity}: unknown key ${key}`);
    }
    const base = table[entity];
    const def = override.default === undefined ? base?.default : checkRule(override.default, entity);
    if (def === undefined) throw new AuthorityConfigError(`${entity}: no default owner`);
    const fields: Record<string, OwnerRule> = { ...base?.fields };
    if (override.fields !== undefined) {
      if (!isPlainObject(override.fields))
        throw new AuthorityConfigError(`${entity}: fields must be an object`);
      for (const [field, rule] of Object.entries(override.fields)) {
        fields[field] = checkRule(rule, `${entity}.${field}`);
      }
    }
    merged[entity] = { default: def, fields };
  }
  return merged;
}

/** The rule that owns `field` of `entity`, or null when the table has no rule for the entity (OQ-089). */
export function ownerOf(entity: EntityType, field: string, table: AuthorityTable = DEFAULT_AUTHORITY) {
  const rule = table[entity];
  if (!rule) return null;
  return rule.fields?.[field] ?? rule.default;
}

/** A source of changes. `integrationId` identifies an integration's source; without one, type and name do. */
export interface SourceRef {
  type: SourceType;
  name: string;
  integrationId?: string | null;
}

export interface IncomingSource extends SourceRef {
  /** Set for a change marked agent-generated whatever its source type, e.g. `progress.published` (BR-012). */
  agentGenerated?: boolean;
}

/** Position of a change at its source: `sequence` (per-entity counter) first, `occurredAt` otherwise. */
export interface OrderStamp {
  sequence?: number | null;
  /** RFC 3339 timestamp. */
  occurredAt: string;
}

export interface FieldState {
  value: unknown;
  /** Stamp of the change that set the value; absent when unknown. */
  order?: OrderStamp | null;
}

export interface CurrentRecord {
  /** The source the record came from; owns the fields whose rule is `origin`. */
  origin: SourceRef;
  fields: Readonly<Record<string, FieldState>>;
}

export interface ChangeInput {
  entityType: EntityType;
  source: IncomingSource;
  order: OrderStamp;
  /** Field → new value, as in the canonical payload. */
  changes: Readonly<Record<string, unknown>>;
  /** The stored record; null or absent when the change creates it. */
  current?: CurrentRecord | null;
  table?: AuthorityTable;
}

export const FIELD_OUTCOMES = ["applied", "skipped", "conflict"] as const;
export type FieldOutcome = (typeof FIELD_OUTCOMES)[number];

/** `sync_results.result` (OQ-044); `failed` is the worker's, never a resolver's. */
export const SYNC_RESULTS = ["applied", "skipped", "conflict", "failed"] as const;
export type SyncResult = (typeof SYNC_RESULTS)[number];

export const DECISION_REASONS = {
  /** The change creates the record; every field comes from the creating source (OQ-089). */
  created: "applied",
  /** The owning source, newer than the stored value. */
  authoritative: "applied",
  /** The owning source, older than the stored value. */
  stale: "skipped",
  /** Same value as stored. */
  unchanged: "skipped",
  /** A derived source on a field it does not own (BR-003, OQ-088). */
  derived_source: "skipped",
  /** The event carries no fields. */
  no_changes: "skipped",
  /** A non-owning source with a different value (OQ-087). */
  not_owner: "conflict",
  /** The owning source, same position as the stored value but a different value. */
  same_order: "conflict",
  /** The table has no rule for the entity (OQ-089). */
  no_authority: "conflict",
} as const satisfies Record<string, FieldOutcome>;
export type DecisionReason = keyof typeof DECISION_REASONS;

export interface FieldDecision {
  field: string;
  outcome: FieldOutcome;
  reason: DecisionReason;
  /** The rule that owns the field; null when there is none. */
  owner: OwnerRule | null;
  incoming: unknown;
  current: unknown;
}

export interface Resolution {
  result: Exclude<SyncResult, "failed">;
  /** Reason of the first decision with the event's result; null when the result is `applied` (OQ-044). */
  reason: DecisionReason | null;
  /** One decision per changed field, in input order: nothing is dropped (BR-006). */
  decisions: FieldDecision[];
  /** The fields to write: those whose decision is `applied`. */
  apply: Record<string, unknown>;
}

/** Whether `source` is a derived, never authoritative source (BR-003, OQ-088). */
export function isDerived(source: IncomingSource): boolean {
  return DERIVED_SOURCE_TYPES.has(source.type) || source.agentGenerated === true;
}

/** Whether `source` is the owner named by `rule` for a record that came from `origin`. */
export function isOwner(rule: OwnerRule, source: SourceRef, origin: SourceRef): boolean {
  return rule === "origin" ? sameSource(source, origin) : source.type === rule;
}

/**
 * Order of two stamps: negative when `a` is older, positive when newer, 0 when equal. `sequence` decides when
 * both carry one; `occurredAt` only otherwise (BR-005). Callers compare stamps of the owning source only.
 */
export function compareOrder(a: OrderStamp, b: OrderStamp): number {
  if (isSequence(a.sequence) && isSequence(b.sequence)) return Math.sign(a.sequence - b.sequence);
  return Math.sign(Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
}

/** Decide, per field, whether a change applies, is skipped or is a conflict for review (BR-004 – BR-006). */
export function resolveChange(input: ChangeInput): Resolution {
  const table = input.table ?? DEFAULT_AUTHORITY;
  const decisions = Object.entries(input.changes).map(([field, incoming]) =>
    decideField(input, table, field, incoming),
  );
  const apply: Record<string, unknown> = {};
  for (const d of decisions) if (d.outcome === "applied") apply[d.field] = d.incoming;
  return { ...summarize(decisions), decisions, apply };
}

function decideField(input: ChangeInput, table: AuthorityTable, field: string, incoming: unknown) {
  const owner = ownerOf(input.entityType, field, table);
  const state = input.current?.fields[field];
  const decision = (reason: DecisionReason): FieldDecision => ({
    field,
    outcome: DECISION_REASONS[reason],
    reason,
    owner,
    incoming,
    current: state?.value,
  });

  if (owner === null) return decision("no_authority");
  if (!input.current) return decision("created");
  const owns = isOwner(owner, input.source, input.current.origin);
  if (!owns && isDerived(input.source)) return decision("derived_source");
  if (state && sameValue(state.value, incoming)) return decision("unchanged");
  if (!owns) return decision("not_owner");
  if (!state?.order) return decision("authoritative");
  const order = compareOrder(input.order, state.order);
  if (order > 0) return decision("authoritative");
  return decision(order < 0 ? "stale" : "same_order");
}

function summarize(decisions: readonly FieldDecision[]): Pick<Resolution, "result" | "reason"> {
  if (decisions.length === 0) return { result: "skipped", reason: "no_changes" };
  const conflict = decisions.find((d) => d.outcome === "conflict");
  if (conflict) return { result: "conflict", reason: conflict.reason };
  if (decisions.some((d) => d.outcome === "applied")) return { result: "applied", reason: null };
  return { result: "skipped", reason: decisions[0]?.reason ?? "no_changes" };
}

function sameSource(a: SourceRef, b: SourceRef): boolean {
  if (a.integrationId || b.integrationId) return a.integrationId === b.integrationId;
  return a.type === b.type && a.name === b.name;
}

/** Structural equality of JSON values; key order does not matter. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]))
    );
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && sameValue(a[k], b[k]));
}

function isSequence(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEntityType(value: string): value is EntityType {
  return (ENTITY_TYPES as readonly string[]).includes(value);
}

function checkRule(rule: unknown, where: string): OwnerRule {
  if (rule !== "origin" && !(SOURCE_TYPES as readonly unknown[]).includes(rule)) {
    throw new AuthorityConfigError(`${where}: unknown owner ${String(rule)}`);
  }
  if (DERIVED_SOURCE_TYPES.has(rule as SourceType)) {
    throw new AuthorityConfigError(`${where}: a derived source cannot own a field (BR-003)`);
  }
  return rule as OwnerRule;
}
