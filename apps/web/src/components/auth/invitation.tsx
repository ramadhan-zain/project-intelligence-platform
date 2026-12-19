"use client";

import {
  acceptInvitationRoute,
  declineInvitationRoute,
  getInvitationRoute,
  type InvitationPreview,
  signOutRoute,
} from "@pip/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { SESSION_KEY, useSession } from "@/lib/session";
import { authErrorMessage } from "./messages";
import { SignUpForm } from "./sign-up-form";

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

/** S-03 / F-2: accept or decline an invitation, signing in or up inline when needed. */
export function Invitation({ token }: { token: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const session = useSession();
  const invitation = useQuery<InvitationPreview>({
    queryKey: ["invitation", token],
    queryFn: () => api.call(getInvitationRoute, { params: { token } }),
    retry: false,
  });
  const [error, setError] = useState<string | null>(null);
  const [declined, setDeclined] = useState(false);

  if (invitation.isPending || session.isPending) return <Skeleton className="h-32" />;
  const inv = invitation.data;
  if (inv?.state !== "pending") {
    return (
      <div className="grid gap-3 text-sm">
        <p className="font-medium">This invitation can&apos;t be used</p>
        <p className="text-muted-foreground">
          It expired, was revoked or was already accepted. Ask an admin
          {inv ? ` of ${inv.organization.name}` : ""} to send a new one.
        </p>
        <Button asChild variant="outline">
          <Link href="/sign-in">Go to sign in</Link>
        </Button>
      </div>
    );
  }
  if (declined) return <Alert>You declined the invitation to {inv.organization.name}.</Alert>;

  const summary = (
    <p className="text-sm">
      <b>{inv.invited_by?.name ?? "An admin"}</b> invited <span className="font-mono">{inv.email}</span> to
      join <b>{inv.organization.name}</b> as <b>{inv.role}</b>.{" "}
      <span className="text-muted-foreground">Expires {dateFormat.format(new Date(inv.expires_at))}.</span>
    </p>
  );

  const user = session.data?.user;
  if (!user) {
    return (
      <div className="grid gap-4">
        {summary}
        <SignUpForm invitation={{ token, email: inv.email }} />
        <p className="text-sm text-muted-foreground">
          Have an account?{" "}
          <Link
            href={`/sign-in?email=${encodeURIComponent(inv.email)}&next=${encodeURIComponent(`/invitations/${token}`)}`}
            className="text-primary hover:underline"
          >
            Sign in
          </Link>
        </p>
      </div>
    );
  }

  if (user.email.toLowerCase() !== inv.email.toLowerCase()) {
    return (
      <div className="grid gap-4">
        <Alert>
          This invitation is for <span className="font-mono">{inv.email}</span>; you&apos;re signed in as{" "}
          <span className="font-mono">{user.email}</span>.
        </Alert>
        <Button
          onClick={async () => {
            await api.call(signOutRoute);
            await queryClient.invalidateQueries({ queryKey: SESSION_KEY });
          }}
        >
          Sign out and continue
        </Button>
      </div>
    );
  }

  async function accept() {
    setError(null);
    try {
      const next = await api.call(acceptInvitationRoute, { params: { token } });
      queryClient.setQueryData(SESSION_KEY, next);
      const joined = next.memberships.find((m) => m.organization.name === inv?.organization.name);
      router.replace(joined ? `/${joined.organization.slug}` : "/");
    } catch (err) {
      setError(authErrorMessage(err));
    }
  }

  async function decline() {
    setError(null);
    try {
      await api.call(declineInvitationRoute, { params: { token } });
      setDeclined(true);
    } catch (err) {
      setError(authErrorMessage(err));
    }
  }

  return (
    <div className="grid gap-4">
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {summary}
      <div className="flex gap-2">
        <Button onClick={accept}>Accept and continue</Button>
        <Button variant="ghost" onClick={decline}>
          Decline
        </Button>
      </div>
    </div>
  );
}
