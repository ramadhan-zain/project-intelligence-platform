// Texts of the invitation and password-reset e-mails (T-119). Plain text: no tracking, nothing to render.
import type { MailMessage } from "./mailer.js";

export interface InvitationMailInput {
  to: string;
  organizationName: string;
  inviterName: string;
  role: string;
  link: string;
  expiresAt: Date;
}

export function invitationMail(input: InvitationMailInput): MailMessage {
  return {
    to: input.to,
    subject: `${input.inviterName} invited you to ${input.organizationName}`,
    text: [
      `${input.inviterName} invited you to join ${input.organizationName} as ${input.role}.`,
      "",
      `Accept or decline: ${input.link}`,
      "",
      `The link works until ${input.expiresAt.toISOString()}. If you did not expect this, ignore this e-mail.`,
    ].join("\n"),
  };
}

export function passwordResetMail(to: string, link: string): MailMessage {
  return {
    to,
    subject: "Reset your password",
    text: [
      `Choose a new password: ${link}`,
      "",
      "The link works once, for one hour. Using it signs you out everywhere.",
      "If you did not ask for this, ignore this e-mail: your password stays as it is.",
    ].join("\n"),
  };
}
