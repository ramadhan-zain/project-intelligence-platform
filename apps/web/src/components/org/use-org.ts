"use client";

import { useParams } from "next/navigation";
import { activeMemberships, useSession } from "@/lib/session";

/** The organization of the current `/:orgSlug` route and the caller's role in it. */
export function useCurrentOrg() {
  const { orgSlug } = useParams<{ orgSlug: string }>();
  const session = useSession();
  const membership = activeMemberships(session.data).find((m) => m.organization.slug === orgSlug);
  return {
    session,
    org: membership?.organization,
    role: membership?.role,
    isAdmin: membership?.role === "owner" || membership?.role === "admin",
  };
}

export const orgKey = (orgId: string) => ["org", orgId] as const;
