import type { Task } from "@pip/contracts";
import { StatusPill } from "@/components/projects/status-pill";
import { Badge } from "@/components/ui/badge";
import { isSourceTask, sourceName } from "./shared";

/** Source badge (screens.md §2): the repository a synchronized task comes from; "Platform" text otherwise. */
export function SourceBadge({ task }: { task: Pick<Task, "source"> }) {
  if (!isSourceTask(task)) return <span className="text-xs text-muted-foreground">Platform</span>;
  return (
    <Badge
      className="border-[color:var(--prov-source)] text-[color:var(--prov-source)]"
      title={task.source.path ?? undefined}
    >
      ⎇ {sourceName(task)}
    </Badge>
  );
}

/** `Agent` until a person accepts the agent's change; muted `Agent · accepted` after (BR-012, OQ-050). */
export function AgentBadge({ agent }: { agent: Task["agent"] }) {
  if (!agent) return null;
  if (agent.accepted_at) return <span className="text-xs text-muted-foreground">Agent · accepted</span>;
  return (
    <Badge className="border-[color:var(--prov-agent)] bg-[color:var(--prov-agent)] text-white">Agent</Badge>
  );
}

/** Canonical status with the source's own value next to it when they differ (FR-3.10). */
export function TaskStatus({ task }: { task: Pick<Task, "status" | "original_status"> }) {
  const differs = task.original_status !== null && task.original_status.toLowerCase() !== task.status;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <StatusPill status={task.status} />
      {differs ? <span className="text-xs text-muted-foreground">orig: "{task.original_status}"</span> : null}
    </span>
  );
}

/** Blocked marker: text and icon, never colour alone (AC-10). */
export function BlockedMarker({ task }: { task: Pick<Task, "is_blocked" | "blocked_by_count"> }) {
  if (!task.is_blocked) return null;
  return (
    <span className="text-xs font-medium text-status-blocked">
      ⛔ blocked{task.blocked_by_count > 0 ? ` by ${task.blocked_by_count}` : ""}
    </span>
  );
}
