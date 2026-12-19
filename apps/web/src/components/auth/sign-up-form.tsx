"use client";

import { PASSWORD_MIN_LENGTH, signUpRoute } from "@pip/contracts";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { SESSION_KEY } from "@/lib/session";
import { Field } from "./auth-card";
import { authErrorMessage } from "./messages";

/**
 * S-02 sign-up. Without `invitation` it creates an organization owned by the new user (OQ-028); with one it
 * joins the inviting organization, the e-mail fixed to the invited one (OQ-055).
 */
export function SignUpForm({ invitation }: { invitation?: { token: string; email: string } }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [email, setEmail] = useState(invitation?.email ?? "");
  const [password, setPassword] = useState("");
  const [organization, setOrganization] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = invitation
        ? { name, email, password, invitation_token: invitation.token }
        : { name, email, password, organization_name: organization };
      const session = await api.call(signUpRoute, { body });
      queryClient.setQueryData(SESSION_KEY, session);
      const slug = session.memberships[0]?.organization.slug;
      router.replace(slug ? `/${slug}` : "/");
    } catch (err) {
      setError(authErrorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Field id="name" label="Your name">
        <Input
          id="name"
          autoComplete="name"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field id="email" label="E-mail">
        <Input
          id="email"
          type="email"
          autoComplete="email"
          required
          readOnly={Boolean(invitation)}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </Field>
      <Field id="password" label="Password" hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}>
        <Input
          id="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN_LENGTH}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>
      {invitation ? null : (
        <Field id="organization" label="Organization name" hint="You become its owner.">
          <Input
            id="organization"
            required
            value={organization}
            onChange={(e) => setOrganization(e.target.value)}
          />
        </Field>
      )}
      <Button type="submit" disabled={busy}>
        {busy ? "Creating…" : invitation ? "Create account and join" : "Create organization"}
      </Button>
      {invitation ? null : (
        <p className="text-sm text-muted-foreground">
          Have an account?{" "}
          <Link href="/sign-in" className="text-primary hover:underline">
            Sign in
          </Link>
        </p>
      )}
    </form>
  );
}
