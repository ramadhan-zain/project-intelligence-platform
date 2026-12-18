// Outgoing e-mail (T-119, OQ-056): SMTP when `SMTP_URL` is set, otherwise a capture transport that logs each
// message and keeps it, so development and tests work without a mail server.
import nodemailer from "nodemailer";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

const DEFAULT_FROM = "Project Intelligence Platform <no-reply@localhost>";

/** Sends through the SMTP server of `url` (e.g. `smtps://user:change-me@smtp.example.com:465`). */
export function createSmtpMailer(url: string, from: string): Mailer {
  const transport = nodemailer.createTransport(url);
  return {
    async send(message) {
      await transport.sendMail({ from, ...message });
    },
  };
}

export interface CaptureOptions {
  /** Called with each message. Default: `console.info`. */
  log?: (line: string) => void;
  /** Log the body too. Links carry one-time tokens, so off in production. */
  logBody?: boolean;
}

/** Keeps every message in `messages` (newest last) and logs it; sends nothing. */
export class CaptureMailer implements Mailer {
  readonly messages: MailMessage[] = [];
  readonly #log: (line: string) => void;
  readonly #logBody: boolean;

  constructor(options: CaptureOptions = {}) {
    this.#log = options.log ?? ((line) => console.info(line));
    this.#logBody = options.logBody ?? true;
  }

  async send(message: MailMessage): Promise<void> {
    this.messages.push(message);
    const head = `[mail] to=${message.to} subject=${JSON.stringify(message.subject)}`;
    this.#log(this.#logBody ? `${head}\n${message.text}` : `${head} (body not logged)`);
  }
}

/** SMTP from `SMTP_URL` and `MAIL_FROM`; without `SMTP_URL`, a capture transport. */
export function mailerFromEnv(env: NodeJS.ProcessEnv = process.env): Mailer {
  const from = env.MAIL_FROM || DEFAULT_FROM;
  if (env.SMTP_URL) {
    if (!env.MAIL_FROM) throw new Error("MAIL_FROM must be set when SMTP_URL is set");
    return createSmtpMailer(env.SMTP_URL, from);
  }
  return new CaptureMailer({ logBody: env.NODE_ENV !== "production" });
}
