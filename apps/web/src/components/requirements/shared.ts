import type { RequirementDetail } from "@pip/contracts";
import { projectKey } from "@/lib/sse";

export const label = (value: string) => value.replaceAll("_", " ");

export const requirementKey = (projectId: string, requirementId: string) =>
  [...projectKey(projectId), "requirement", requirementId] as const;

/** Badge text for the approval of the latest version: words, never colour alone. */
export function approvalLabel(r: Pick<RequirementDetail, "approval_status" | "version">): string {
  switch (r.approval_status) {
    case "approved":
      return `v${r.version} approved`;
    case "rejected":
      return `v${r.version} rejected`;
    case "pending":
      return `v${r.version} awaiting approval`;
    default:
      return `v${r.version} draft`;
  }
}
