"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { AuthCard } from "@/components/auth/auth-card";
import { LAST_ORG_STORAGE } from "@/components/shell/app-shell";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { activeMemberships, useRequiredSession } from "@/lib/session";

/** Home (F-1): to the last used organization, else the first; no organization → ask for an invitation. */
export default function Home() {
  const router = useRouter();
  const session = useRequiredSession();
  const memberships = activeMemberships(session.data);

  useEffect(() => {
    if (memberships.length === 0) return;
    const last = window.localStorage.getItem(LAST_ORG_STORAGE);
    const target = memberships.find((m) => m.organization.slug === last) ?? memberships[0];
    if (target) router.replace(`/${target.organization.slug}`);
  }, [memberships, router]);

  if (!session.data || memberships.length > 0) {
    return (
      <div className="p-6">
        <Skeleton className="h-8 w-64" />
      </div>
    );
  }
  return (
    <AuthCard title="You're not in an organization yet">
      <div className="grid gap-4 text-sm">
        <p>
          Ask an admin to invite <span className="font-mono">{session.data.user.email}</span>, or create your
          own organization.
        </p>
        <Button asChild>
          <Link href="/sign-up">Create organization</Link>
        </Button>
      </div>
    </AuthCard>
  );
}
