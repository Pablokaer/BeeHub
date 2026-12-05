/**
 * Exponential backoff with jitter: `min` doubled per attempt, capped at `max`, then spread
 * by ±20% so many clients recovering at once don't retry in lockstep (never below `min`).
 */
export function backoffDelay(attempt: number, { min = 4_000, max = 60_000, random = Math.random } = {}) {
  const base = Math.min(max, min * 2 ** Math.max(0, attempt));
  const jittered = base * (0.8 + random() * 0.4);
  return Math.round(Math.min(max, Math.max(min, jittered)));
}
