import "server-only";
import type { z } from "zod";
import type { supportRequestSchema } from "@/lib/validation";
import { SUPPORT_CATEGORIES, resolveContactAddresses } from "@/lib/contact";
import { siteConfig } from "@/lib/constants";
import { db } from "./db";
import { env } from "./env";
import { audit } from "./audit";
import { ForbiddenError, NotFoundError, StepUpRequiredError } from "./errors";
import { enqueue, flushInlineJobs } from "./jobs/queue";
import { logger } from "./logger";
import { sendEmail } from "./mail/mailer";
import { rateLimit } from "./security/rate-limit";
import { hasRecentTwoFactor, isStaff, type Actor, type RequestContext } from "./auth/types";

/**
 * The public contact form (LAUNCH-10). Anyone can write, signed in or not: support questions, people
 * locked out of their account, abuse reports and takedown notices from non-members, privacy (LGPD)
 * and security reports. Each message is stored (so none is lost when mail delivery fails) and
 * forwarded by the `deliver-support-request` job to the team address of its category
 * (src/lib/contact.ts). Staff read open requests at /moderation/support.
 *
 * Abuse controls: the caller runs the bot check first (src/server/security/bot-check.ts), and every
 * submission is rate-limited per client address (or site-wide when it is unknown) and per sender
 * address. Nothing is ever mailed to the address the sender typed, so the form can't be used to send
 * email to third parties; the team replies from its own mailbox.
 */

export type SupportRequestInput = z.output<typeof supportRequestSchema>;

/** Attempts before a delivery job is DEAD; the request stays in the staff inbox either way. */
const DELIVER_MAX_ATTEMPTS = 10;

export async function submitSupportRequest(input: SupportRequestInput, ctx: RequestContext = {}) {
  if (ctx.ip) await rateLimit("contact", ctx.ip);
  else await rateLimit("contactGlobal", "*");
  await rateLimit("contactAddress", input.email);
  const request = await db.$transaction(async (tx) => {
    const row = await tx.supportRequest.create({
      data: { category: input.category, name: input.name, email: input.email, subject: input.subject, message: input.message, url: input.url ?? null },
      select: { id: true, category: true },
    });
    await enqueue("deliver-support-request", { requestId: row.id }, { tx, dedupeKey: `deliver-support-request:${row.id}`, maxAttempts: DELIVER_MAX_ATTEMPTS });
    return row;
  });
  // No content or address in the log line: they are personal data.
  logger.info("support.request_received", { requestId: request.id, category: request.category });
  await flushInlineJobs();
  return { id: request.id };
}

/** Short reference shown to the sender and in the forwarded subject, to match replies to requests. */
export const supportReference = (id: string) => id.slice(-8).toUpperCase();

/**
 * The `deliver-support-request` job: mails the request to its team address. Idempotent: a request
 * already forwarded is left alone. A transport failure throws, so the queue retries with backoff.
 */
export async function deliverSupportRequest(requestId: string) {
  const r = await db.supportRequest.findUnique({ where: { id: requestId } });
  if (!r || r.notifiedAt) return;
  const meta = SUPPORT_CATEGORIES[r.category];
  const to = resolveContactAddresses(env())[meta.channel];
  const text = [
    `New message from the ${siteConfig.name} contact form.`,
    "",
    `Category: ${meta.label}`,
    `From: ${r.name} <${r.email}>`,
    ...(r.url ? [`About: ${r.url}`] : []),
    `Received: ${r.createdAt.toISOString()}`,
    `Reference: ${supportReference(r.id)}`,
    "",
    r.message,
    "",
    "Reply to the sender's address above from the team mailbox. Mark the request handled at:",
    new URL("/moderation/support", env().APP_URL).toString(),
    ...(r.category === "ACCOUNT_RECOVERY" ? ["", "Account recovery: follow docs/ops/account-recovery.md. Verify identity out of band before using the recovery tool."] : []),
  ].join("\n");
  await sendEmail({ to, subject: `[${siteConfig.name} ${r.category.toLowerCase().replace("_", " ")}] ${r.subject} (#${supportReference(r.id)})`, text, kind: "support-request" });
  await db.supportRequest.updateMany({ where: { id: r.id, notifiedAt: null }, data: { notifiedAt: new Date() } });
}

/** Dead-job hook: the team address never got it. It is still listed at /moderation/support. */
export async function failSupportRequestDelivery(requestId: string) {
  logger.error("support.delivery_dead", { requestId });
}

/** Staff only, with a second factor entered recently in this session (SEC-09). */
function assertStaff(actor: Actor) {
  if (!isStaff(actor)) throw new ForbiddenError();
  if (!hasRecentTwoFactor(actor)) throw new StepUpRequiredError();
}

/** The staff inbox: open requests oldest first, or handled ones newest first. */
export async function listSupportRequests(actor: Actor, opts: { handled?: boolean; take?: number } = {}) {
  assertStaff(actor);
  return db.supportRequest.findMany({
    where: { handledAt: opts.handled ? { not: null } : null },
    orderBy: { createdAt: opts.handled ? "desc" : "asc" },
    take: Math.min(Math.max(opts.take ?? 100, 1), 200),
  });
}

/** Marks a request handled (or open again). Handled requests are purged a year later (src/server/retention.ts). */
export async function setSupportRequestHandled(actor: Actor, requestId: string, handled: boolean) {
  assertStaff(actor);
  const updated = await db.supportRequest.updateMany({ where: { id: requestId }, data: { handledAt: handled ? new Date() : null } });
  if (updated.count !== 1) throw new NotFoundError();
  await audit({ actorId: actor.id, action: handled ? "support.request_handled" : "support.request_reopened", entityType: "SupportRequest", entityId: requestId });
}
