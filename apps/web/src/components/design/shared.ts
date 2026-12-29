import type { DesignReference } from "@pip/contracts";
import { projectKey } from "@/lib/sse";

export const designKey = (projectId: string, designReferenceId: string) =>
  [...projectKey(projectId), "design-reference", designReferenceId] as const;

/** Approval as words, never colour alone. */
export function reviewLabel(status: DesignReference["approval_status"]): string {
  switch (status) {
    case "approved":
      return "approved";
    case "rejected":
      return "changes requested";
    case "pending":
      return "in review";
    default:
      return "not reviewed";
  }
}

/** "2 of 3 tasks done", or that nothing is linked to count. */
export function progressLabel(p: DesignReference["progress"]): string {
  if (p.total === 0) return "no tasks linked";
  return `${p.done} of ${p.total} task${p.total === 1 ? "" : "s"} done`;
}
