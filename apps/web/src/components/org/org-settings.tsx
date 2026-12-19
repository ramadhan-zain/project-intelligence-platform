"use client";

import { Alert } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { GeneralSettings } from "./general-settings";
import { Invitations } from "./invitations";
import { Members } from "./members";
import { useCurrentOrg } from "./use-org";

/** S-04 organization admin (FR-1.1, FR-1.2): owners and admins only; anyone else gets a 403 page. */
export function OrgSettings() {
  const { session, org, role, isAdmin } = useCurrentOrg();
  if (session.isPending) return <Skeleton className="h-32" />;
  if (!org || !session.data) return null;
  if (!isAdmin) {
    return (
      <Alert>
        <b>403 · No access.</b> Only owners and admins manage the organization.
      </Alert>
    );
  }
  return (
    <section className="grid gap-6">
      <h1 className="text-2xl">Organization settings</h1>
      <GeneralSettings orgId={org.id} />
      <div className="grid gap-3">
        <h2 className="text-lg">Members</h2>
        <Members orgId={org.id} myUserId={session.data.user.id} iAmOwner={role === "owner"} />
      </div>
      <Invitations orgId={org.id} iAmOwner={role === "owner"} />
    </section>
  );
}
