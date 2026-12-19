import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const TONE: Record<string, string> = {
  backlog: "text-status-backlog",
  todo: "text-status-todo",
  in_progress: "text-status-in-progress",
  in_review: "text-status-in-review",
  blocked: "text-status-blocked",
  done: "text-status-done",
  cancelled: "text-status-cancelled line-through",
};

/** A canonical status as text with its colour (never colour alone). */
export function StatusPill({ status }: { status: string }) {
  return <Badge className={cn("border-current bg-card", TONE[status])}>{status.replace("_", " ")}</Badge>;
}
