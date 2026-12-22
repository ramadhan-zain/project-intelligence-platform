// Schema version compatibility (T-057; FR-9.15, FR-3.21; event-envelope-contract.md, adapter-contract.md
// §Compatibility). Intake accepts every supported `schema_version` and stores the payload as received; the
// processor upcasts it step by step (v1 → v2 → … → current) before applying it, so an adapter that still sends an
// older version keeps working and the repository restructures nothing. Adapter versions: `../adapter/compatibility.ts`.
import type { z } from "zod";
import type { EventType } from "./envelope.js";
import { EVENT_PAYLOAD_SCHEMAS } from "./registry.js";

/** Turns a valid payload of version `n` into one of version `n + 1`. */
export type Upcaster = (payload: Record<string, unknown>) => Record<string, unknown>;

/**
 * Upcasters by event type, keyed by the version they read (`{ 1: v1 → v2 }`). Every version but the newest of
 * an event type needs one; none exist while every type is at version 1.
 */
export const EVENT_UPCASTERS: { readonly [T in EventType]?: Readonly<Record<number, Upcaster>> } = {};

export interface SchemaRegistry {
  schemas: { readonly [T in EventType]?: Readonly<Record<number, z.ZodType>> };
  upcasters: { readonly [T in EventType]?: Readonly<Record<number, Upcaster>> };
}

const PLATFORM_REGISTRY: SchemaRegistry = { schemas: EVENT_PAYLOAD_SCHEMAS, upcasters: EVENT_UPCASTERS };

/** The newest payload version of an event type: what processors apply. */
export function currentSchemaVersion(eventType: EventType, registry = PLATFORM_REGISTRY): number | undefined {
  const versions = Object.keys(registry.schemas[eventType] ?? {}).map(Number);
  return versions.length === 0 ? undefined : Math.max(...versions);
}

export type UpcastResult =
  | { success: true; schemaVersion: number; payload: Record<string, unknown> }
  | { success: false; reason: "unsupported_schema_version" | "invalid_payload"; message: string };

/**
 * A payload of any supported version as the current version: checked against its own schema, then upcast and
 * checked one version at a time. The input is not changed.
 */
export function upcastPayload(
  eventType: EventType,
  schemaVersion: number,
  payload: unknown,
  registry = PLATFORM_REGISTRY,
): UpcastResult {
  const schemas = registry.schemas[eventType] ?? {};
  const current = currentSchemaVersion(eventType, registry);
  if (current === undefined || schemas[schemaVersion] === undefined || schemaVersion > current) {
    return {
      success: false,
      reason: "unsupported_schema_version",
      message: `schema_version ${schemaVersion} of ${eventType} is not supported`,
    };
  }
  let version = schemaVersion;
  let value: unknown = payload;
  for (;;) {
    const parsed = schemas[version]?.safeParse(value);
    if (!parsed?.success) {
      const issue = parsed?.error.issues[0];
      return {
        success: false,
        reason: "invalid_payload",
        message: `${eventType} v${version}: ${issue ? `${issue.path.join(".") || "payload"} ${issue.message}` : "no schema"}`,
      };
    }
    const data = parsed.data as Record<string, unknown>;
    if (version === current) return { success: true, schemaVersion: version, payload: data };
    const upcaster = registry.upcasters[eventType]?.[version];
    if (!upcaster) {
      return {
        success: false,
        reason: "unsupported_schema_version",
        message: `no upcaster from ${eventType} v${version} to v${version + 1}`,
      };
    }
    value = upcaster(structuredClone(data));
    version += 1;
  }
}

/** Every older version of every event type reaches the current one (a guard for new versions). */
export function missingUpcasters(registry = PLATFORM_REGISTRY): string[] {
  const missing: string[] = [];
  for (const [eventType, schemas] of Object.entries(registry.schemas)) {
    const current = currentSchemaVersion(eventType as EventType, registry) ?? 0;
    for (const version of Object.keys(schemas ?? {}).map(Number)) {
      if (version < current && !registry.upcasters[eventType as EventType]?.[version]) {
        missing.push(`${eventType} v${version}`);
      }
    }
  }
  return missing.sort();
}
