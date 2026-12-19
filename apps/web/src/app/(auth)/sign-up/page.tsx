import { AuthCard } from "@/components/auth/auth-card";
import { SignUpForm } from "@/components/auth/sign-up-form";

export default function SignUpPage() {
  return (
    <AuthCard title="Create your organization" description="Everyone else joins by invitation.">
      <SignUpForm />
    </AuthCard>
  );
}
