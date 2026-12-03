import "server-only";
import nodemailer, { type Transporter } from "nodemailer";
import { db } from "../db";
import { env } from "../env";
import { logger } from "../logger";
import { isSuppressed } from "./suppression";

export type OutgoingEmail = { to: string; subject: string; text: string; kind: string };

let transporter: Transporter | null | undefined;

function getTransport(): Transporter | null {
  if (transporter !== undefined) return transporter;
  const { SMTP_URL: url, MAIL_TRANSPORT } = env();
  transporter = url && MAIL_TRANSPORT !== "log" ? nodemailer.createTransport(url) : null;
  return transporter;
}

/**
 * Every email is recorded in the outbox first. With SMTP configured it is delivered
 * immediately; without it (local development, or MAIL_TRANSPORT=log) it stays in the outbox
 * with status LOGGED and can be read at /dev/mailbox.
 *
 * Recipients on the suppression list (permanent bounces, complaints, manual) are never sent
 * to, whatever the kind of email: that includes verification and password-reset mail, because
 * repeatedly mailing a dead or complaining address damages the sending domain's reputation.
 * Such emails are recorded with status SUPPRESSED.
 */
export async function sendEmail(email: OutgoingEmail) {
  // Production outbox metadata must not retain reset links or private message bodies.
  const production = env().NODE_ENV === "production";
  const suppressed = await isSuppressed(email.to);
  const row = await db.emailOutbox.create({ data: {
    ...email, text: production ? "[Email body omitted in production]" : email.text, status: suppressed ? "SUPPRESSED" : "QUEUED",
  } });
  if (suppressed) {
    logger.warn("mail.suppressed", { kind: email.kind, outboxId: row.id });
    return;
  }
  const transport = getTransport();
  if (!transport) {
    await db.emailOutbox.update({ where: { id: row.id }, data: { status: "LOGGED" } });
    logger.info("mail.logged", { kind: email.kind, outboxId: row.id });
    return;
  }
  try {
    await transport.sendMail({ from: env().MAIL_FROM, to: email.to, subject: email.subject, text: email.text });
    await db.emailOutbox.update({ where: { id: row.id }, data: { status: "SENT", sentAt: new Date() } });
  } catch (err) {
    logger.error("mail.failed", { err, outboxId: row.id });
    await db.emailOutbox.update({
      where: { id: row.id },
      data: { status: "FAILED", error: production ? "Delivery failed" : err instanceof Error ? err.message.slice(0, 500) : "unknown" },
    });
  }
}
