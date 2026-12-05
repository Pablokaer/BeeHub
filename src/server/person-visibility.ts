import "server-only";
import { HIDDEN_PERSON_NAME } from "@/lib/people";
import type { Actor } from "./auth/types";

/**
 * A member who sets their profile to MEMBERS-only (`Profile.visibility`) must not be
 * identifiable by signed-out visitors on any surface: cards, bylines, member lists,
 * comments, likers, network lists, opportunity creators.
 *
 * Services select people with `personSelect` / `userCardSelect` (src/server/selects.ts),
 * which carry `profile.visibility`, and pass their result through `redactPeople` before
 * returning it. For a signed-out viewer every person in the result (any object with a
 * `username` and a `profile`) whose profile is not PUBLIC becomes a neutral placeholder:
 * empty username (no link), "BeeHub member", no headline, no avatar. It fails closed: a
 * person selected without `visibility` is treated as members-only. Signed-in viewers get
 * the result unchanged.
 */
export function redactPeople<T>(viewer: Pick<Actor, "id"> | null | undefined, data: T): T {
  if (viewer) return data;
  return redact(data) as T;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function isPerson(o: Record<string, unknown>) {
  return typeof o.username === "string" && "profile" in o;
}

function isPublicPerson(o: Record<string, unknown>) {
  return isPlainObject(o.profile) && o.profile.visibility === "PUBLIC";
}

function redact(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(redact);
  if (!isPlainObject(v)) return v;
  if (isPerson(v) && !isPublicPerson(v)) return placeholder(v);
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) out[k] = redact(val);
  return out;
}

/** Keeps the shape (so callers and types still work) but nothing that identifies the member. */
function placeholder(person: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(person)) {
    if (k === "id" || k === "status") out[k] = val;
    else if (k === "username") out[k] = "";
    else if (k === "profile") out[k] = isPlainObject(val) ? hiddenProfile(val) : null;
    else out[k] = Array.isArray(val) ? [] : isPlainObject(val) ? redact(val) : val;
  }
  return out;
}

function hiddenProfile(profile: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(profile)) {
    if (k === "visibility") out[k] = "MEMBERS";
    else if (k === "displayName") out[k] = HIDDEN_PERSON_NAME;
    else out[k] = Array.isArray(val) ? [] : typeof val === "boolean" ? false : null;
  }
  return out;
}
