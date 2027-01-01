"use client";

import {
  type Approval,
  type ChangeRequest,
  getRisksRoute,
  listApprovalsRoute,
  listChangeRequestsRoute,
  type ProjectRisks,
  type RiskFlag,
  type RiskFlagKind,
} from "@pip/contracts";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { projectKey } from "@/lib/sse";

const dayFormat = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", timeZone: "UTC" });
/** A calendar date `YYYY-MM-DD`. */
const day = (d: unknown) => (typeof d === "string" ? dayFormat.format(new Date(`${d}T00:00:00Z`)) : "—");
/** An instant, in the reader's time zone. */
const when = (iso: unknown) =>
  typeof iso === "string" ? new Date(iso).toLocaleDateString("en", { day: "numeric", month: "short" }) : "—";
const days = (n: unknown) => `${n} ${n === 1 ? "day" : "days"}`;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Change requests decided this many days back still show as recent (OQ-193). */
export const RECENT_DECISION_DAYS = 30;

export const KIND_LABELS: Record<RiskFlagKind, string> = {
  task_overdue: "Overdue task",
  task_blocked: "Blocked too long",
  milestone_overdue: "Late milestone",
  approval_pending: "Approval waiting",
};

/** What the rule read, in words (FR-6.7): dates, days elapsed and the threshold. */
function flagInputs(f: RiskFlag): string {
  const i = f.inputs;
  switch (f.kind) {
    case "task_overdue":
      return `due ${day(i.due_date)}, today ${day(i.today)} · status ${String(i.status).replace("_", " ")}`;
    case "task_blocked":
      return `blocked ${days(i.days_blocked)} since ${when(i.blocked_since)} · threshold ${days(i.blocked_days)}`;
    case "milestone_overdue": {
      const titles = f.related.map((t) => t.title);
      const shown = titles.slice(0, 3).join(", ");
      const more = titles.length > 3 ? ` and ${titles.length - 3} more` : "";
      return `target ${day(i.target_date)}, today ${day(i.today)} · ${titles.length} unfinished: ${shown}${more}`;
    }
    case "approval_pending":
      return `pending ${days(i.days_pending)} since ${when(i.requested_at)} · threshold ${days(i.approval_pending_days)}`;
  }
}

function flagHref(f: RiskFlag, base: string): string {
  if (f.entity.type === "task") return `${base}/tasks/${f.entity.id}`;
  if (f.entity.type === "milestone") return `${base}/gantt`;
  return "#approvals";
}

/**
 * Delivery risks (FR-6.2, OQ-014): every flag with the rule that fired, the item and what the rule read, then every
 * rule checked with its count, the thresholds and the date judged on, so a quiet panel still says what was looked at.
 */
export function DeliveryRisks({ projectId, base }: { projectId: string; base: string }) {
  const risks = useQuery<ProjectRisks>({
    queryKey: [...projectKey(projectId), "risks"],
    queryFn: () => api.call(getRisksRoute, { params: { projectId } }),
  });
  return (
    <section aria-label="Delivery risks" className="grid gap-3 rounded-md border bg-card p-4 text-sm">
      <h2 className="font-medium">
        Delivery risks{risks.data ? ` · ${risks.data.flags.length}` : ""}
        <span className="ml-2 text-xs font-normal text-muted-foreground">whole project</span>
      </h2>
      {risks.isPending ? <Skeleton className="h-16" /> : null}
      {risks.isError ? <p className="text-destructive">Risks could not be loaded.</p> : null}
      {risks.data ? (
        <>
          {risks.data.flags.length === 0 ? (
            <p className="text-muted-foreground">No rule raised a risk.</p>
          ) : (
            <ul aria-label="Risk flags" className="grid gap-2">
              {risks.data.flags.map((f) => (
                <li key={`${f.kind}-${f.entity.id}`} className="grid gap-0.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge className="border-status-blocked text-status-blocked">
                      ⚠ {KIND_LABELS[f.kind]}
                    </Badge>
                    <Link href={flagHref(f, base)} className="font-medium hover:underline">
                      {f.entity.title || "Untitled"}
                    </Link>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Rule: {f.rule}. {flagInputs(f)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">How risks are found</summary>
            <ul aria-label="Risk rules" className="mt-2 grid gap-1">
              {risks.data.rules.map((r) => (
                <li key={r.kind} className="flex justify-between gap-2">
                  <span>
                    {KIND_LABELS[r.kind]}: {r.rule}
                  </span>
                  <span>{r.count}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2">
              Thresholds: blocked {days(risks.data.thresholds.blocked_days)}, approval pending{" "}
              {days(risks.data.thresholds.approval_pending_days)}. Judged on {day(risks.data.today)} (
              {risks.data.time_zone}).
            </p>
          </details>
        </>
      ) : null}
    </section>
  );
}

function approvalHref(a: Approval, base: string): string {
  switch (a.entity_type) {
    case "requirement":
      return `${base}/requirements/${a.entity_id}`;
    case "design_reference":
      return `${base}/design/${a.entity_id}`;
    case "deliverable":
      return `${base}/gantt`;
    default:
      return `${base}/requirements`;
  }
}

/** Outstanding approvals (FR-6.2): pending ones, internal and asked of clients, oldest first. */
export function PendingApprovals({ projectId, base }: { projectId: string; base: string }) {
  const approvals = useQuery({
    queryKey: [...projectKey(projectId), "approvals", "pending"],
    queryFn: () =>
      api.call(listApprovalsRoute, { params: { projectId }, query: { status: ["pending"], limit: 20 } }),
  });
  const items = [...(approvals.data?.items ?? [])].reverse();
  const total = approvals.data?.total ?? items.length;
  return (
    <section
      id="approvals"
      aria-label="Outstanding approvals"
      className="grid gap-2 rounded-md border bg-card p-4 text-sm"
    >
      <h2 className="font-medium">Outstanding approvals{approvals.data ? ` · ${total}` : ""}</h2>
      {approvals.isPending ? <Skeleton className="h-16" /> : null}
      {approvals.isError ? <p className="text-destructive">Approvals could not be loaded.</p> : null}
      {approvals.data && items.length === 0 ? (
        <p className="text-muted-foreground">Nothing is waiting for approval.</p>
      ) : null}
      <ul className="grid gap-1.5">
        {items.map((a) => (
          <li key={a.id} className="grid">
            <span className="flex flex-wrap items-center gap-2">
              <Link href={approvalHref(a, base)} className="font-medium hover:underline">
                {a.target.code ? `${a.target.code} ` : ""}
                {a.target.title || a.entity_type.replace("_", " ")}
              </Link>
              <Badge>{a.approval_type === "client" ? "client" : "internal"}</Badge>
            </span>
            <span className="text-xs text-muted-foreground">
              {a.entity_type.replace("_", " ")} · asked by {a.requested_by?.name ?? "—"} · since{" "}
              {when(a.created_at)}
            </span>
          </li>
        ))}
      </ul>
      {total > items.length ? (
        <p className="text-xs text-muted-foreground">and {total - items.length} more</p>
      ) : null}
    </section>
  );
}

/**
 * Requirement changes (FR-6.2): change requests waiting for a decision, and those decided in the last
 * `RECENT_DECISION_DAYS` days (OQ-193).
 */
export function RequirementChanges({ projectId, base }: { projectId: string; base: string }) {
  const changes = useQuery({
    queryKey: [...projectKey(projectId), "change-requests", "overview"],
    queryFn: async () => {
      const [open, decided] = await Promise.all([
        api.call(listChangeRequestsRoute, {
          params: { projectId },
          query: { status: ["submitted"], limit: 20 },
        }),
        api.call(listChangeRequestsRoute, {
          params: { projectId },
          query: { status: ["approved", "rejected", "implemented"], limit: 50 },
        }),
      ]);
      const since = Date.now() - RECENT_DECISION_DAYS * DAY_MS;
      return {
        open: open.items,
        openTotal: open.total ?? open.items.length,
        decided: decided.items.filter((c) => c.decision && Date.parse(c.decision.at) >= since),
      };
    },
  });
  const row = (c: ChangeRequest, note: string) => (
    <li key={c.id} className="grid">
      <Link
        href={c.requirement ? `${base}/requirements/${c.requirement.id}` : `${base}/requirements`}
        className="font-medium hover:underline"
      >
        {c.code} {c.title}
      </Link>
      <span className="text-xs text-muted-foreground">
        {c.requirement ? `${c.requirement.code} · ` : ""}
        {note}
      </span>
    </li>
  );
  return (
    <section aria-label="Requirement changes" className="grid gap-2 rounded-md border bg-card p-4 text-sm">
      <h2 className="font-medium">Requirement changes</h2>
      {changes.isPending ? <Skeleton className="h-16" /> : null}
      {changes.isError ? <p className="text-destructive">Change requests could not be loaded.</p> : null}
      {changes.data ? (
        <>
          <h3 className="text-xs text-muted-foreground">Waiting for a decision · {changes.data.openTotal}</h3>
          {changes.data.open.length === 0 ? (
            <p className="text-muted-foreground">None.</p>
          ) : (
            <ul aria-label="Change requests waiting" className="grid gap-1.5">
              {changes.data.open.map((c) =>
                row(c, `raised by ${c.created_by?.name ?? "—"} · ${when(c.created_at)}`),
              )}
            </ul>
          )}
          <h3 className="text-xs text-muted-foreground">Decided in the last {RECENT_DECISION_DAYS} days</h3>
          {changes.data.decided.length === 0 ? (
            <p className="text-muted-foreground">None.</p>
          ) : (
            <ul aria-label="Change requests decided" className="grid gap-1.5">
              {changes.data.decided.map((c) =>
                row(c, `${c.decision?.status} by ${c.decision?.by?.name ?? "—"} · ${when(c.decision?.at)}`),
              )}
            </ul>
          )}
        </>
      ) : null}
    </section>
  );
}
