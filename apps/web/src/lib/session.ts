"use client";

// The signed-in user and their organizations (R-01). A 401 sends the browser to sign-in, keeping where it was.
import { getSessionRoute, type SessionResponse } from "@pip/contracts";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { api, errorCode } from "./api";

export const SESSION_KEY = ["session"] as const;

export function useSession() {
  return useQuery<SessionResponse | null>({
    queryKey: SESSION_KEY,
    queryFn: async () => {
      try {
        return await api.call(getSessionRoute);
      } catch (err) {
        if (errorCode(err) === "unauthorized") return null;
        throw err;
      }
    },
    staleTime: 60_000,
  });
}

/** As `useSession`, redirecting to `/sign-in?next=<here>` when nobody is signed in. */
export function useRequiredSession() {
  const query = useSession();
  const router = useRouter();
  useEffect(() => {
    // Wait for a refetch in flight: a stale "signed out" must not bounce a user who just signed in.
    if (query.data === null && !query.isFetching) {
      const next = `${window.location.pathname}${window.location.search}`;
      router.replace(`/sign-in?next=${encodeURIComponent(next)}`);
    }
  }, [query.data, query.isFetching, router]);
  return query;
}

/** Active memberships only: an invited or suspended one opens nothing. */
export function activeMemberships(session: SessionResponse | null | undefined) {
  return (session?.memberships ?? []).filter((m) => m.status === "active");
}

/** A `next` value that stays on this site (a path, never `//host`). */
export function safeNext(next: string | null): string | null {
  return next && /^\/(?!\/)/.test(next) ? next : null;
}
