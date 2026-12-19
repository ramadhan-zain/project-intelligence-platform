"use client";

import { forgotPasswordRoute, PASSWORD_MIN_LENGTH, resetPasswordRoute } from "@pip/contracts";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { Field } from "./auth-card";
import { authErrorMessage } from "./messages";

/** "Forgot password" (OQ-066): always the same answer, whether or not the account exists. */
export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await api.call(forgotPasswordRoute, { body: { email } });
      setSent(true);
    } catch (err) {
      setError(authErrorMessage(err));
    }
  }

  if (sent) {
    return (
      <Alert>
        If an account exists for <span className="font-mono">{email}</span>, a link to set a new password is
        on its way. It is valid for 1 hour.
      </Alert>
    );
  }
  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Field id="email" label="E-mail">
        <Input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Button type="submit">Send link</Button>
      <Link href="/sign-in" className="text-sm text-primary hover:underline">
        Back to sign in
      </Link>
    </form>
  );
}

/** `/reset-password?token=…` from the e-mailed link (T-119): sets a new password, then signs in again. */
export function ResetPasswordForm() {
  const token = useSearchParams().get("token") ?? "";
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(
    token ? null : "The link is incomplete. Request a new one.",
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await api.call(resetPasswordRoute, { body: { token, password } });
      setDone(true);
    } catch (err) {
      setError(authErrorMessage(err));
    }
  }

  if (done) {
    return (
      <Alert>
        Your password is set. You were signed out everywhere.{" "}
        <Link href="/sign-in" className="text-primary hover:underline">
          Sign in
        </Link>
      </Alert>
    );
  }
  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <Field id="password" label="New password" hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}>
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
      <Button type="submit" disabled={!token}>
        Set password
      </Button>
    </form>
  );
}
