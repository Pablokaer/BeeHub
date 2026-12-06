import type { NotificationText } from "../notification-text";

/**
 * Payload of every background job type. Adding a job type means adding its payload here and its
 * handler in ./registry.ts (the registry's type makes the second step mandatory).
 * Payloads are stored as JSON: keep them to plain strings, numbers, booleans, arrays and objects.
 */
export type JobPayloads = {
  /** One page of ENTITY_UPDATE notifications for the followers of an organization or project. */
  "notify-entity-followers": {
    postId: string;
    actorId: string;
    entity: { kind: "org"; organizationId: string } | { kind: "project"; projectId: string };
    /** Follower id the page starts after (exclusive); absent on the first page. */
    after?: string;
  };
  /** MENTION notifications for the members, organizations and projects mentioned in a post or comment. */
  "notify-mentions": {
    /** Where the mentions are; nothing is sent if it was deleted or removed before the job ran. */
    source: { postId: string } | { commentId: string };
    actorId: string;
    targets: { kind: "user" | "org" | "project"; id: string }[];
    href: string;
    /** Rendered in each recipient's language; a plain string comes from a job queued before I18N-02. */
    text: string | NotificationText;
  };
  /** OPPORTUNITY_MATCH notifications for the best-matching members of a newly published opportunity. */
  "notify-matching-members": { opportunityId: string; actorId: string };
  /** Computes the member's missing "Best match" scores (src/server/match-scores.ts). Deduplicated per member while it waits. */
  "fill-match-scores": { userId: string };
  /**
   * Renders and delivers one EmailOutbox row (src/server/mail/outbox.ts). Only the row id: never put
   * addresses, bodies or tokens in a payload, which staff can see.
   */
  "send-email": { outboxId: string };
  /** One run of a recurring task from src/server/jobs/schedule.ts, for the slot starting at `slot` (ISO time). */
  "scheduled-task": { task: string; slot: string };
  /**
   * Deletes uploaded files of a deleted account from the storage (src/server/auth/erasure.ts). Their
   * MediaAsset rows are already gone; the random storage keys are the only record of what is left.
   */
  "erase-media": { keys: string[] };
  /**
   * Forwards one message of the public contact form to its team address (src/server/support.ts). Only
   * the row id: the message and the sender's address stay in the SupportRequest row.
   */
  "deliver-support-request": { requestId: string };
};

export type JobType = keyof JobPayloads;
