/**
 * Display helpers for person cards. Services replace a members-only person with a
 * placeholder for signed-out visitors (see src/server/person-visibility.ts): the
 * placeholder has an empty username, so it has no profile link and no stable seed.
 */

export const HIDDEN_PERSON_NAME = "BeeHub member";

type PersonRef = { username: string; profile?: { displayName: string } | null };

/** True for the neutral placeholder that stands in for a members-only profile. */
export function isHiddenPerson(p: { username: string }) {
  return p.username === "";
}

/** Profile URL, or null for the placeholder (it must not link anywhere). */
export function personHref(p: { username: string }) {
  return isHiddenPerson(p) ? null : `/u/${p.username}`;
}

export function personName(p: PersonRef) {
  if (isHiddenPerson(p)) return HIDDEN_PERSON_NAME;
  return p.profile?.displayName ?? p.username;
}
