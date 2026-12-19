"use client";

import { githubSignInRoute, signInRoute } from "@pip/contracts";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { SESSION_KEY, safeNext } from "@/lib/session";
import { Field } from "./auth-card";
import { authErrorMessage } from "./messages";

/** S-02 sign-in: e-mail and password, or GitHub (OQ-002). Lands on `next`, else the home redirect. */
export function SignInForm() {
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const next = safeNext(params.get("next")) ?? "/";
  const [email, setEmail] = useState(params.get("email") ?? "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(
    params.get("error") ? "GitHub sign-in did not complete." : null,
  );
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const session = await api.call(signInRoute, { body: { email, password } });
      queryClient.setQueryData(SESSION_KEY, session);
      router.replace(next);
    } catch (err) {
      setError(authErrorMessage(err));
      setBusy(false);
    }
  }

  async function github() {
    setError(null);
    try {
      const { url } = await api.call(githubSignInRoute, { body: { callback_path: next } });
      window.location.assign(url);
    } catch (err) {
      setError(authErrorMessage(err));
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Button type="button" variant="outline" onClick={github}>
        Continue with GitHub
      </Button>
      <div className="text-center text-xs text-muted-foreground">or</div>
      <Field id="email" label="E-mail">
        <Input
          id="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </Field>
      <Field id="password" label="Password">
        <Input
          id="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>
      <Link href="/forgot-password" className="text-sm text-primary hover:underline">
        Forgot password?
      </Link>
      <Button type="submit" disabled={busy}>
        {busy ? "Signing in…" : "Sign in"}
      </Button>
      <p className="text-sm text-muted-foreground">
        New here?{" "}
        <Link href="/sign-up" className="text-primary hover:underline">
          Create an organization
        </Link>
        . Joining a team? Use the link in your invitation e-mail.
      </p>
    </form>
  );
}
