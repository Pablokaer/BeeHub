import "server-only";
import { Prisma } from "@/generated/prisma/client";
import type { FunnelEventType } from "@/generated/prisma/enums";
import { db } from "./db";
import { ForbiddenError, StepUpRequiredError } from "./errors";
import { logger } from "./logger";
import { hasRecentTwoFactor, isStaff, type Actor } from "./auth/types";

/**
 * Activation funnel (PROD-01). Each member gets at most one event per step: the first
 * time they reached it. Events are first-party rows with no IP, user agent or content,
 * and they are deleted with the account.
 */
export const FUNNEL_STEPS: { type: FunnelEventType; label: string }[] = [
  { type: "SIGNUP", label: "Signed up" },
  { type: "EMAIL_VERIFIED", label: "Verified email" },
  { type: "PROFILE_COMPLETED", label: "Completed profile" },
  { type: "PROJECT_CREATED", label: "Created a project" },
  { type: "OPPORTUNITY_PUBLISHED", label: "Published an opportunity" },
  { type: "APPLICATION_SENT", label: "Sent an application" },
  { type: "APPLICATION_ACCEPTED", label: "Had an application accepted" },
];

/**
 * Records the first time a member reaches a funnel step. Idempotent (later occurrences are
 * ignored) and best-effort: a failure is logged and never fails the user's action.
 */
export async function recordFunnelEvent(userId: string, type: FunnelEventType): Promise<void> {
  try {
    await db.funnelEvent.createMany({ data: [{ userId, type }], skipDuplicates: true });
  } catch (err) {
    logger.warn("funnel.record_failed", { err, type });
  }
}

/**
 * The profile counts as complete once the profile items of the onboarding checklist
 * (`profileCompleteness`) are done: headline, at least one skill, availability and a picture.
 */
export function isProfileComplete(p: { headline?: string | null | undefined; skills: readonly unknown[]; availability: readonly unknown[]; avatarKey?: string | null | undefined; avatarArt?: string | null | undefined }) {
  return !!p.headline && p.skills.length > 0 && p.availability.length > 0 && !!(p.avatarKey || p.avatarArt);
}

// ───────────── Admin report ─────────────

export type FunnelStepRow = { type: FunnelEventType; label: string; users: number; /** Share of the previous step; null for the first step or when the previous step is 0. */ conversion: number | null };
export type FunnelCohort = { week: string; steps: FunnelStepRow[] };
export type FunnelCountRow = { week: string; type: string; users: number | bigint };

const DAY_MS = 86400 * 1000;

/** Monday 00:00 UTC of the week containing `d` (Postgres `date_trunc('week', …)`). */
export function startOfUtcWeek(d: Date) {
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  return new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * DAY_MS);
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
/** Timestamps are stored as UTC `timestamp(3)`; pass bounds as plain timestamp text. */
const sqlTimestamp = (d: Date) => d.toISOString().slice(0, 23);

function stepsFrom(count: (type: FunnelEventType) => number): FunnelStepRow[] {
  let prev: number | null = null;
  return FUNNEL_STEPS.map(({ type, label }) => {
    const users = count(type);
    const conversion = prev === null || prev === 0 ? null : users / prev;
    prev = users;
    return { type, label, users, conversion };
  });
}

/**
 * Turns per-(cohort week, step) counts into one row per week, newest first, with empty
 * weeks filled in, plus a total over all the weeks.
 */
export function buildFunnelCohorts(rows: FunnelCountRow[], since: Date, weeks: number) {
  const counts = new Map(rows.map((r) => [`${r.week}|${r.type}`, Number(r.users)]));
  const cohorts: FunnelCohort[] = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const week = isoDay(new Date(since.getTime() + i * 7 * DAY_MS));
    cohorts.push({ week, steps: stepsFrom((type) => counts.get(`${week}|${type}`) ?? 0) });
  }
  const total = stepsFrom((type) => cohorts.reduce((sum, c) => sum + (c.steps.find((s) => s.type === type)?.users ?? 0), 0));
  return { cohorts, total };
}

/**
 * Signup cohorts by week (UTC, Monday start) for the last `weeks` weeks, the current one
 * included: for each cohort, how many of its members reached each step so far. Steps can be
 * reached in any order, so a step may exceed the one before it. Staff only, with a second factor
 * entered recently in this session, like the other staff tools (SEC-09).
 */
export async function funnelReport(actor: Actor, opts: { now?: Date; weeks?: number } = {}) {
  if (!isStaff(actor)) throw new ForbiddenError();
  if (!hasRecentTwoFactor(actor)) throw new StepUpRequiredError();
  const weeks = Math.min(Math.max(Math.trunc(opts.weeks ?? 12), 1), 52);
  const thisWeek = startOfUtcWeek(opts.now ?? new Date());
  const since = new Date(thisWeek.getTime() - (weeks - 1) * 7 * DAY_MS);
  const until = new Date(thisWeek.getTime() + 7 * DAY_MS);
  const rows = await db.$queryRaw<FunnelCountRow[]>(Prisma.sql`
    SELECT to_char(date_trunc('week', s."createdAt"), 'YYYY-MM-DD') AS week,
           e."type"::text AS type,
           count(*)::int AS users
    FROM "FunnelEvent" s
    JOIN "FunnelEvent" e ON e."userId" = s."userId"
    WHERE s."type" = 'SIGNUP'
      AND s."createdAt" >= ${sqlTimestamp(since)}::timestamp
      AND s."createdAt" < ${sqlTimestamp(until)}::timestamp
    GROUP BY 1, 2`);
  return { since, until, ...buildFunnelCohorts(rows, since, weeks) };
}
