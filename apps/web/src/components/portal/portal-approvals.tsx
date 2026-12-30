"use client";

// Client portal approvals and change requests (T-081, AC-24, OQ-178). With `approval` (and not `read_only`) a
// client reviews an approval asked of it, with what it is about, and approves or rejects it with a comment; and
// raises a change request against an approved requirement, submitted at once for the project's organization to
// decide. The requirement changes only when they accept it.
import {
  createPortalChangeRequestRoute,
  decidePortalApprovalRoute,
  getPortalApprovalRoute,
  listPortalRequirementsRoute,
  type PortalProject,
  type PortalRequirement,
  type ProposedChange,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage } from "@/lib/api";
import { projectKey } from "@/lib/sse";

const label = (value: string) => value.replace(/_/g, " ");

/** The share lets the client approve and raise change requests. */
export const canApprove = (permissions: readonly string[]) =>
  permissions.includes("approval") && !permissions.includes("read_only");

export function usePortalRequirements(projectId: string, enabled: boolean) {
  return useQuery<PortalRequirement[]>({
    queryKey: [...projectKey(projectId), "portal", "requirements"],
    queryFn: async () => (await api.call(listPortalRequirementsRoute, { params: { projectId } })).items,
    enabled,
  });
}

type PendingApproval = PortalProject["pending_approvals"][number];

/** What a pending approval is about, in words. */
export function approvalSubject(a: PendingApproval): string {
  if (a.change_request) return `${a.change_request.code} ${a.change_request.title}`;
  if (a.requirement) return `${a.requirement.code} ${a.requirement.title} (v${a.requirement.version})`;
  if (a.milestone) return `Deliverable: ${a.milestone.name}`;
  return label(a.entity_type);
}

/** The review dialog of one approval asked of the client. */
export function ApprovalReview({
  projectId,
  approval,
  writable,
  onDone,
}: {
  projectId: string;
  approval: PendingApproval;
  writable: boolean;
  onDone: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const detail = useQuery({
    queryKey: [...projectKey(projectId), "portal", "approval", approval.id],
    queryFn: () => api.call(getPortalApprovalRoute, { params: { projectId, approvalId: approval.id } }),
  });
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function decide(decision: "approved" | "rejected") {
    setError(null);
    try {
      await api.call(decidePortalApprovalRoute, {
        params: { projectId, approvalId: approval.id },
        body: { decision, comment: comment.trim() || null },
      });
      await queryClient.invalidateQueries({ queryKey: [...projectKey(projectId), "portal"] });
      onDone(decision === "approved" ? "Approved. Thank you." : "Rejected. The team has been told.");
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const d = detail.data;
  return (
    <DialogContent
      title={`Review: ${approvalSubject(approval)}`}
      description="Approve or reject what you are asked."
    >
      <div className="grid gap-3 text-sm">
        {detail.isPending ? <Skeleton className="h-24" /> : null}
        {detail.isError ? <Alert variant="destructive">{errorMessage(detail.error)}</Alert> : null}
        {d?.requirement ? (
          <dl className="grid gap-2">
            <Item
              term="Requirement"
              text={`${d.requirement.code} ${d.requirement.title}, version ${d.requirement.version}`}
            />
            <Item term="Description" text={d.requirement.description} />
            <Item term="Acceptance criteria" text={d.requirement.acceptance_criteria} />
          </dl>
        ) : null}
        {d?.change_request ? (
          <dl className="grid gap-2">
            <Item term="Change request" text={`${d.change_request.code} ${d.change_request.title}`} />
            <Item term="Reason" text={d.change_request.reason} />
            <Item term="Description" text={d.change_request.description} />
            {d.change_request.proposed
              ? Object.entries(d.change_request.proposed).map(([field, value]) => (
                  <Item key={field} term={`Proposed ${label(field)}`} text={String(value ?? "none")} />
                ))
              : null}
          </dl>
        ) : null}
        {d?.milestone ? (
          <Item term="Deliverable" text={`${d.milestone.name} (${label(d.milestone.status)})`} />
        ) : null}
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        {writable ? (
          <>
            <label htmlFor="portal-decision-comment" className="font-medium">
              Comment <span className="font-normal text-muted-foreground">(optional)</span>
            </label>
            <textarea
              id="portal-decision-comment"
              className="min-h-20 rounded-md border bg-card p-2"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  Cancel
                </Button>
              </DialogClose>
              <Button type="button" variant="outline" onClick={() => decide("rejected")}>
                Reject
              </Button>
              <Button type="button" onClick={() => decide("approved")}>
                Approve
              </Button>
            </div>
          </>
        ) : (
          <p className="text-muted-foreground">This share does not let your organization decide approvals.</p>
        )}
      </div>
    </DialogContent>
  );
}

function Item({ term, text }: { term: string; text: string }) {
  if (!text) return null;
  return (
    <div>
      <dt className="text-xs font-medium text-muted-foreground">{term}</dt>
      <dd className="whitespace-pre-wrap">{text}</dd>
    </div>
  );
}

/** "Request a change": a change request against an approved requirement, submitted at once. */
export function RequestChangeForm({
  projectId,
  onCancel,
  onDone,
}: {
  projectId: string;
  onCancel: () => void;
  onDone: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const requirements = usePortalRequirements(projectId, true);
  const [requirementId, setRequirementId] = useState("");
  const [title, setTitle] = useState("");
  const [reason, setReason] = useState("");
  const [criteria, setCriteria] = useState("");
  const [error, setError] = useState<string | null>(null);
  const chosen = requirements.data?.find((r) => r.id === requirementId);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!chosen) return;
    setError(null);
    const proposed: ProposedChange | null =
      criteria.trim() && criteria !== chosen.acceptance_criteria ? { acceptance_criteria: criteria } : null;
    try {
      const created = await api.call(createPortalChangeRequestRoute, {
        params: { projectId },
        body: { requirement_id: chosen.id, title, reason, proposed },
      });
      await queryClient.invalidateQueries({ queryKey: [...projectKey(projectId), "portal"] });
      onDone(`${created.code} sent. ${chosen.code} stays as it is until the team accepts it.`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (requirements.isPending) return <Skeleton className="h-24" />;
  if (requirements.isError) return <Alert variant="destructive">{errorMessage(requirements.error)}</Alert>;
  if (requirements.data.length === 0) {
    return <p className="text-sm text-muted-foreground">No approved requirements to change yet.</p>;
  }
  return (
    <form
      onSubmit={submit}
      className="grid gap-2 rounded-md border p-3 text-sm"
      aria-label="Request a change"
    >
      <label htmlFor="portal-cr-requirement" className="font-medium">
        Requirement
      </label>
      <NativeSelect
        id="portal-cr-requirement"
        required
        value={requirementId}
        onChange={(e) => {
          setRequirementId(e.target.value);
          setCriteria(requirements.data.find((r) => r.id === e.target.value)?.acceptance_criteria ?? "");
        }}
      >
        <option value="">Choose…</option>
        {requirements.data.map((r) => (
          <option key={r.id} value={r.id}>
            {r.code} {r.title}
          </option>
        ))}
      </NativeSelect>
      <label htmlFor="portal-cr-title" className="font-medium">
        What should change
      </label>
      <Input id="portal-cr-title" required value={title} onChange={(e) => setTitle(e.target.value)} />
      <label htmlFor="portal-cr-reason" className="font-medium">
        Why
      </label>
      <Input id="portal-cr-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      {chosen ? (
        <>
          <label htmlFor="portal-cr-criteria" className="font-medium">
            Acceptance criteria as they should read
          </label>
          <textarea
            id="portal-cr-criteria"
            className="min-h-20 rounded-md border bg-card p-2"
            value={criteria}
            onChange={(e) => setCriteria(e.target.value)}
          />
        </>
      ) : null}
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={!chosen}>
          Send change request
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** The dialog wrapper, so the portal page keeps one open review at a time. */
export function ApprovalDialog({
  projectId,
  approval,
  writable,
  onClose,
  onDone,
}: {
  projectId: string;
  approval: PendingApproval | null;
  writable: boolean;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  return (
    <Dialog open={approval !== null} onOpenChange={(open) => (open ? null : onClose())}>
      {approval ? (
        <ApprovalReview projectId={projectId} approval={approval} writable={writable} onDone={onDone} />
      ) : null}
    </Dialog>
  );
}
