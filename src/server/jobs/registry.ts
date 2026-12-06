import "server-only";
import { eraseStoredMedia } from "../auth/erasure";
import { deliverOutboxEmail, failOutboxEmail } from "../mail/outbox";
import { notifyMatchingMembers } from "../matching";
import { runMatchScoreFill } from "../match-scores";
import { deliverEntityFollowerNotifications, deliverMentionNotifications } from "../posts";
import { logger } from "../logger";
import { deliverSupportRequest, failSupportRequestDelivery } from "../support";
import type { JobPayloads, JobType } from "./types";

/** `workerId` is the claim (`Job.lockedBy`); a long handler can use it with `jobId` to refresh its lock. */
export type JobContext = { jobId: string; attempt: number; workerId: string };
export type JobHandler<T extends JobType> = (payload: JobPayloads[T], ctx: JobContext) => Promise<void>;
export type JobHandlers = { [K in JobType]: JobHandler<K> };
export type JobDeadHandlers = { [K in JobType]?: (payload: JobPayloads[K]) => Promise<void> };

/**
 * One handler per job type. Handlers may run more than once for the same job (a retry after a
 * partial failure, or a reclaimed lock), so they must be idempotent: the notification handlers skip
 * recipients who already have the notification.
 */
export const jobHandlers: JobHandlers = {
  "notify-entity-followers": async (p) => {
    await deliverEntityFollowerNotifications(p);
  },
  "notify-mentions": async (p) => {
    await deliverMentionNotifications(p);
  },
  "notify-matching-members": async (p) => {
    await notifyMatchingMembers(p.opportunityId, p.actorId);
  },
  // Idempotent: only scores that are missing or outdated are written.
  "fill-match-scores": async (p, ctx) => {
    await runMatchScoreFill(p.userId, ctx.jobId);
  },
  // Throws on transport failure, so the queue retries with backoff; SENT only after SMTP accepted it.
  "send-email": async (p) => {
    await deliverOutboxEmail(p.outboxId);
  },
  // Runs the task under its advisory lock (skipped, not failed, while another run holds it). Loaded
  // lazily: the scheduler imports the runner, which imports this registry.
  "scheduled-task": async (p, ctx) => {
    const { runScheduledJob } = await import("./scheduler");
    await runScheduledJob(p, ctx);
  },
  // Throws on storage failure, so an outage is retried with backoff (deleting a missing file is not an error).
  "erase-media": async (p) => {
    await eraseStoredMedia(p.keys);
  },
  // Throws on transport failure, so the queue retries; the request stays in the staff inbox regardless.
  "deliver-support-request": async (p) => {
    await deliverSupportRequest(p.requestId);
  },
};

/**
 * Optional hooks run once a job becomes DEAD (out of attempts, after a failure or a lock that expired),
 * to record the final failure in the domain.
 */
export const jobDeadHandlers: JobDeadHandlers = {
  "send-email": async (p) => {
    await failOutboxEmail(p.outboxId);
  },
  // Every retry of this slot failed (the runner already reported `job.dead`). The next slot enqueues a fresh run.
  "scheduled-task": async (p) => {
    logger.error("scheduled_task.dead", { task: p.task, slot: p.slot });
  },
  // Files of a deleted account are still in the storage: the DEAD job keeps their keys for a manual retry.
  "erase-media": async (p) => {
    logger.error("media.erase_dead", { files: p.keys.length });
  },
  "deliver-support-request": async (p) => {
    await failSupportRequestDelivery(p.requestId);
  },
};
