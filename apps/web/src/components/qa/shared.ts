import type { QaResult } from "@pip/contracts";

/** A result in words, never colour alone; a test not completed says where it stands. */
export function outcomeLabel(r: Pick<QaResult, "test_status" | "result">): string {
  if (r.test_status !== "completed") return r.test_status === "planned" ? "planned" : "testing";
  return r.result ?? "completed";
}

const TONE: Record<string, string> = {
  passed: "text-status-done",
  failed: "text-destructive",
  blocked: "text-status-blocked",
  skipped: "text-muted-foreground",
};

export const outcomeTone = (result: string | null) =>
  result ? (TONE[result] ?? "") : "text-muted-foreground";
