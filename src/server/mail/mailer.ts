import "server-only";
import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../env";
import { logger } from "../logger";
import { REDACT_MAX_INPUT, redactSecrets } from "../security/redact";
import { isSuppressed } from "./suppression";

export type OutgoingEmail = {
  to: string;
  subject: string;
  text: string;
  kind: string;
  /**
   * Extra headers, e.g. `List-Unsubscribe` and `List-Unsubscribe-Post` on notification digests
   * (RFC 8058). Transactional mail (verification, reset, security notices) has none. Never stored.
   */
  headers?: Record<string, string> | undefined;
};

/**
 * What happened to an email that did not throw:
 * - SENT: the SMTP server accepted it;
 * - LOGGED: no transport (development, or MAIL_TRANSPORT=log), nothing was sent;
 * - SUPPRESSED: the recipient is on the suppression list, nothing was sent.
 */
export type SendResult = { status: "SENT" | "LOGGED" | "SUPPRESSED" };

/**
 * The transport failed (connection, authentication, rejected recipient...). Its message is already
 * sanitized (no addresses, URLs or tokens), so it can be stored in Job.lastError and EmailOutbox.error.
 */
export class EmailDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailDeliveryError";
  }
}

let transporter: Transporter | null | undefined;

function getTransport(): Transporter | null {
  if (transporter !== undefined) return transporter;
  const { SMTP_URL: url, MAIL_TRANSPORT } = env();
  transporter = url && MAIL_TRANSPORT !== "log" ? nodemailer.createTransport(url) : null;
  return transporter;
}

/** A short, storable description of a transport error: nodemailer's code and SMTP reply code, plus the redacted message. */
export function describeDeliveryError(err: unknown): string {
  const e = (err ?? {}) as { code?: unknown; responseCode?: unknown; message?: unknown };
  const parts = [typeof e.code === "string" ? `code ${e.code}` : null, typeof e.responseCode === "number" ? `reply ${e.responseCode}` : null].filter(Boolean);
  const message = typeof e.message === "string" ? redactSecrets(e.message.slice(0, REDACT_MAX_INPUT)).slice(0, 200) : "";
  return `SMTP delivery failed${parts.length ? ` (${parts.join(", ")})` : ""}${message ? `: ${message}` : ""}`;
}

/**
 * Delivers one email and reports what happened. Throws EmailDeliveryError when the transport fails,
 * so the caller (the `send-email` job) is retried with the queue's backoff. Does not touch the
 * outbox: the job records the outcome (src/server/mail/outbox.ts).
 *
 * Recipients on the suppression list (permanent bounces, complaints, manual) are never sent to,
 * whatever the kind of email: that includes verification and password-reset mail, because
 * repeatedly mailing a dead or complaining address damages the sending domain's reputation.
 */
export async function sendEmail(email: OutgoingEmail): Promise<SendResult> {
  if (await isSuppressed(email.to)) return { status: "SUPPRESSED" };
  const transport = getTransport();
  if (!transport) return { status: "LOGGED" };
  try {
    const { MAIL_FROM, SUPPORT_EMAIL } = env();
    // Replies to the no-reply sender reach support instead of bouncing.
    await transport.sendMail({ from: MAIL_FROM, replyTo: SUPPORT_EMAIL, to: email.to, subject: email.subject, text: email.text, ...(email.headers ? { headers: email.headers } : {}) });
  } catch (err) {
    const description = describeDeliveryError(err);
    logger.warn("mail.transport_failed", { kind: email.kind, error: description });
    throw new EmailDeliveryError(description);
  }
  return { status: "SENT" };
}
