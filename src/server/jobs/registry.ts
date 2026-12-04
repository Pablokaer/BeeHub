import "server-only";
import { deliverOutboxEmail, failOutboxEmail } from "../mail/outbox";
import { notifyMatchingMembers } from "../matching";
import { deliverEntityFollowerNotifications, deliverMentionNotifications } from "../posts";
import type { JobPayloads, JobType } from "./types";

export type JobContext = { jobId: string; attempt: number };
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
  // Throws on transport failure, so the queue retries with backoff; SENT only after SMTP accepted it.
  "send-email": async (p) => {
    await deliverOutboxEmail(p.outboxId);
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
};
