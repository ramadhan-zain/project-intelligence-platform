import { Suspense } from "react";
import { AuthCard } from "@/components/auth/auth-card";
import { SignInForm } from "@/components/auth/sign-in-form";

export default function SignInPage() {
  return (
    <AuthCard title="Sign in to PIP">
      <Suspense>
        <SignInForm />
      </Suspense>
    </AuthCard>
  );
}
