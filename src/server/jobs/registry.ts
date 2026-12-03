import "server-only";
import { notifyMatchingMembers } from "../matching";
import { deliverEntityFollowerNotifications, deliverMentionNotifications } from "../posts";
import type { JobPayloads, JobType } from "./types";

export type JobContext = { jobId: string; attempt: number };
export type JobHandler<T extends JobType> = (payload: JobPayloads[T], ctx: JobContext) => Promise<void>;
export type JobHandlers = { [K in JobType]: JobHandler<K> };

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
};
