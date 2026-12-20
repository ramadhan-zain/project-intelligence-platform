// Logical adapter operations (docs/fsd/adapter-contract.md §Logical operations; FR-3.5). The contract is
// logical: no language or transport is required (FR-3.2), and an adapter implements only what its mode needs.
import type { IntegrationMode } from "../enums.js";

export const ADAPTER_OPERATIONS = [
  "discover",
  "getTasks",
  "getDocuments",
  "getRequirements",
  "getDecisions",
  "normalize",
  "publishEvent",
  "resolveReference",
  "healthCheck",
] as const;
export type AdapterOperation = (typeof ADAPTER_OPERATIONS)[number];

/** The modes that need each operation; an empty list marks an optional one. */
export const ADAPTER_OPERATION_MODES: { readonly [O in AdapterOperation]: readonly IntegrationMode[] } = {
  discover: ["pull", "hybrid"],
  getTasks: ["pull", "hybrid"],
  getDocuments: ["pull", "hybrid"],
  getRequirements: [],
  getDecisions: [],
  normalize: ["push", "pull", "hybrid"],
  publishEvent: ["push", "hybrid"],
  resolveReference: ["push", "pull", "hybrid"],
  healthCheck: ["push", "pull", "hybrid"],
};

/** Operations an adapter in `mode` needs (FR-3.5). */
export function adapterOperationsFor(mode: IntegrationMode): AdapterOperation[] {
  return ADAPTER_OPERATIONS.filter((operation) => ADAPTER_OPERATION_MODES[operation].includes(mode));
}
