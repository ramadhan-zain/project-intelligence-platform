import { AuthCard } from "@/components/auth/auth-card";
import { ForgotPasswordForm } from "@/components/auth/password-forms";

export default function ForgotPasswordPage() {
  return (
    <AuthCard title="Forgot your password?" description="We e-mail you a link to set a new one.">
      <ForgotPasswordForm />
    </AuthCard>
  );
}
