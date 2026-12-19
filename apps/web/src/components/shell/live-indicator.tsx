import type { LiveState } from "@/lib/sse";
import { cn } from "@/lib/utils";

const LABEL: Record<LiveState, string> = {
  connecting: "Connecting…",
  live: "Live",
  reconnecting: "Reconnecting…",
};

/** The SSE state in the top bar (S-01): a dot plus its label, never colour alone. */
export function LiveIndicator({ state }: { state: LiveState }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite">
      <span
        aria-hidden
        className={cn(
          "size-2 rounded-full",
          state === "live"
            ? "bg-status-done"
            : state === "reconnecting"
              ? "bg-prov-stale"
              : "bg-status-backlog",
        )}
      />
      {LABEL[state]}
    </span>
  );
}
