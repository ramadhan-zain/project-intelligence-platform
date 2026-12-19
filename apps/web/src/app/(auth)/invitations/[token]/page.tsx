import { AuthCard } from "@/components/auth/auth-card";
import { Invitation } from "@/components/auth/invitation";

export default async function InvitationPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <AuthCard title="Join an organization">
      <Invitation token={decodeURIComponent(token)} />
    </AuthCard>
  );
}
