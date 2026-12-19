// Messages for the API's auth error codes (S-02); text never relies on colour alone.
import { errorCode, errorMessage } from "@/lib/api";

const MESSAGES: Record<string, string> = {
  invalid_credentials: "E-mail or password is incorrect.",
  email_taken: "An account with this e-mail exists already. Sign in instead.",
  rate_limited: "Too many attempts. Wait a few minutes and try again.",
  email_mismatch: "This invitation is for another e-mail address.",
  invitation_unavailable: "This invitation can't be used: it expired, was revoked or was already used.",
};

export function authErrorMessage(err: unknown): string {
  const code = errorCode(err);
  return (code && MESSAGES[code]) || errorMessage(err);
}
