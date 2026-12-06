/**
 * Turns service, action, page and route calls into matrix outcome codes (§0 of
 * docs/security/authz-matrix.md): A allowed, D denied (403/422/409), N not found or
 * filtered out, 401 unauthenticated, V email not verified, R restricted stub.
 */
import type { ActionState } from "@/lib/action-state";
import { LOCALES } from "@/lib/i18n/locales";
import { feedPtBR } from "@/lib/i18n/messages/feed";
import { projectsPtBR } from "@/lib/i18n/messages/projects";
import { profilesPtBR } from "@/lib/i18n/messages/profiles";
import { localizeServerText } from "@/lib/i18n/server-text";
import type { SiteRole } from "@/generated/prisma/enums";
import { createSession } from "@/server/auth/service";
import { isStaff } from "@/server/auth/types";
import { db } from "@/server/db";
import { sha256 } from "@/server/security/crypto";
import { SESSION_COOKIE } from "@/server/auth/viewer";
import { EmailNotVerifiedError, UnauthenticatedError, isAppError } from "@/server/errors";
import { jar } from "./session-jar";

export type Outcome = string;

/** Maps a thrown error to an outcome; unexpected errors are re-thrown so the test fails loudly. */
export function classifyError(e: unknown): Outcome {
  const digest = (e as { digest?: unknown } | null)?.digest;
  if (typeof digest === "string") {
    if (digest.startsWith("NEXT_REDIRECT")) return digest.includes("/login") ? "401" : "A";
    if (digest.startsWith("NEXT_HTTP_ERROR_FALLBACK;404")) return "N";
  }
  if (isAppError(e)) {
    switch (e.code) {
      case "FORBIDDEN":
      case "VALIDATION":
      case "CONFLICT":
        return "D";
      case "NOT_FOUND":
        return "N";
      case "UNAUTHENTICATED":
        return "401";
      case "EMAIL_NOT_VERIFIED":
        return "V";
    }
  }
  throw e;
}

/** A mutation or command: resolving means allowed. */
export async function act(fn: () => Promise<unknown>): Promise<Outcome> {
  try {
    await fn();
    return "A";
  } catch (e) {
    return classifyError(e);
  }
}

/** A read: `null`/`undefined` means not found. */
export async function view(fn: () => Promise<unknown>): Promise<Outcome> {
  try {
    const r = await fn();
    return r == null ? "N" : "A";
  } catch (e) {
    return classifyError(e);
  }
}

/** A list membership check: "A" when the predicate finds the item, "N" when it's filtered out. */
export async function listed<T>(fn: () => Promise<T[]>, has: (item: T) => boolean): Promise<Outcome> {
  return (await fn()).some(has) ? "A" : "N";
}

// ───────────── Sessions ─────────────

const tokens = new Map<string, string>();

/** Puts the user's session cookie in the jar (or clears it for an anonymous request). */
export async function signIn(user: { id: string; role?: SiteRole } | null) {
  jar.clear();
  if (!user) return;
  let token = tokens.get(user.id);
  if (!token) {
    token = (await createSession(user.id)).token;
    tokens.set(user.id, token);
  }
  // Staff sessions count as recently stepped up (SEC-09), however long the run takes; see mkUser.
  if (isStaff({ role: user.role ?? "USER" })) await db.session.updateMany({ where: { tokenHash: sha256(token) }, data: { twoFactorVerifiedAt: new Date() } });
  jar.set(SESSION_COOKIE, token);
}

export function resetSessions() {
  tokens.clear();
  jar.clear();
}

// ───────────── Entry-point gates (401 and "UNV" cells) ─────────────

type ServerAction = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/** The request entry point whose authentication gate a row's 401/UNV cells describe. */
export type Gate =
  | { action: ServerAction; fields?: Record<string, string> }
  | { page: () => Promise<unknown> }
  | { route: () => Promise<Response> };

/**
 * Actions answer in the request's language (I18N-02's localizeState, I18N-04's projects table, I18N-05's
 * runAction step), and a fixture may have saved pt-BR (AUTH-23), so a gate message is recognized in every wording.
 */
const inEveryLanguage = (message: string, ...more: string[]) => new Set([...LOCALES.map((locale) => localizeServerText(locale, message)), ...more]);
const UNAUTHENTICATED = inEveryLanguage(new UnauthenticatedError().message, feedPtBR.server.generic.unauthenticated, projectsPtBR.server.messages.signIn, profilesPtBR.server.generic.signIn);
const NOT_VERIFIED = inEveryLanguage(new EmailNotVerifiedError().message, feedPtBR.server.generic.unverified, projectsPtBR.server.messages.verifyEmail, profilesPtBR.server.generic.verifyEmail);

/**
 * Calls the entry point as `user` (null = signed out) and reports only what its
 * authentication gate decided: 401, V, or A (passed the gate; whatever happens next is
 * the service's business and is covered by the other cells).
 */
export async function gateOutcome(gate: Gate, user: { id: string } | null): Promise<Outcome> {
  await signIn(user);
  try {
    if ("action" in gate) {
      const fd = new FormData();
      for (const [k, v] of Object.entries(gate.fields ?? {})) fd.set(k, v);
      const r = await gate.action(null, fd);
      if (r && !r.ok && UNAUTHENTICATED.has(r.message)) return "401";
      if (r && !r.ok && NOT_VERIFIED.has(r.message)) return "V";
      return "A";
    }
    if ("route" in gate) {
      const res = await gate.route();
      if (res.status === 401) return "401";
      if (res.status === 403 && (await res.clone().text()).includes("EMAIL_NOT_VERIFIED")) return "V";
      return "A";
    }
    try {
      await gate.page();
      return "A";
    } catch (e) {
      const o = classifyError(e);
      return o === "401" || o === "V" ? o : "A";
    }
  } finally {
    jar.clear();
  }
}

/** Props for calling an App Router page component directly. */
export function pageProps(params: Record<string, string | string[]> = {}, searchParams: Record<string, string> = {}) {
  return { params: Promise.resolve(params), searchParams: Promise.resolve(searchParams) } as never;
}

/** Renders a page component as `user`: a 404 is N, a redirect to /login is 401, anything rendered is A. */
export async function pageOutcome(user: { id: string } | null, render: () => Promise<unknown>): Promise<Outcome> {
  await signIn(user);
  try {
    await render();
    return "A";
  } catch (e) {
    return classifyError(e);
  } finally {
    jar.clear();
  }
}
