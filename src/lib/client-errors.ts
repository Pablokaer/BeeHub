/**
 * Browser error reporting, shared by src/instrumentation-client.ts (window `error` and
 * `unhandledrejection`) and the error boundaries (`error.tsx`, `global-error.tsx`).
 *
 * Reports go to the same-origin POST /api/client-errors (allowed by the CSP's `connect-src 'self'`,
 * no third-party host), which re-scrubs them and hands them to the server's error reporter. What is
 * sent is deliberately small and free of personal data:
 * - the error's name, message and stack, cut to size, with this site's origin and every query string
 *   and fragment removed, and other URLs, email addresses and token-like parameters replaced;
 * - the Next.js `digest` of a server error (the support reference shown to the user);
 * - the first segment of the page path only (`/u`, `/messages`), never the full path, query or title;
 * - no cookies, user id, form values or DOM content.
 * At most MAX_REPORTS different errors are sent per page load, each once.
 */

export const CLIENT_ERRORS_PATH = "/api/client-errors";
export const CLIENT_ERROR_LIMITS = { name: 100, message: 500, stack: 4000, digest: 100 } as const;
export const CLIENT_ERROR_KINDS = ["error", "unhandledrejection", "boundary"] as const;
// `site` and `auth` are reserved for the (site) and (auth) segment boundaries (LAUNCH-20).
export const CLIENT_ERROR_BOUNDARIES = ["app", "site", "auth", "global"] as const;

export type ClientErrorKind = (typeof CLIENT_ERROR_KINDS)[number];
export type ClientErrorBoundary = (typeof CLIENT_ERROR_BOUNDARIES)[number];

/** What the browser sends. Validated again (and re-scrubbed) by the endpoint. */
export type ClientErrorPayload = {
  kind: ClientErrorKind;
  name: string;
  message: string;
  stack?: string;
  digest?: string;
  section?: string;
  boundary?: ClientErrorBoundary;
};

const MAX_REPORTS = 10;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Strips what must not leave the browser; the endpoint applies the full server-side scrubber after this. */
export function sanitizeClientText(text: string, max: number, origin?: string): string {
  let t = text.slice(0, max * 2);
  // Own script URLs become paths, so stacks keep their file names: https://beehub.app/_next/x.js → /_next/x.js
  if (origin) t = t.replace(new RegExp(escapeRegExp(origin), "g"), "");
  return t
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi, "[url]")
    .replace(/[^\s@<>"'(),;:/]+@[^\s@<>"'(),;:/]+/g, "[address]")
    // Query strings and fragments after a path (/reset-password?token=…, chunk.js?dpl=…:1:20 keeps :1:20).
    .replace(/(\/[^\s"'<>()?#]*)[?#][^\s"'<>():]*/g, "$1")
    .replace(/\b(token|password|secret|code|key|sig)=[^\s&"'<>]+/gi, "$1=[redacted]")
    .slice(0, max);
}

/** `/u/janedoe?tab=posts` → `/u`: the area of the site, not the page (paths can hold names and ids). */
export function pathSection(pathname: string): string {
  const first = pathname.split(/[?#]/)[0]!.split("/").filter(Boolean)[0] ?? "";
  return /^[a-z0-9-]{1,40}$/.test(first) ? `/${first}` : "/";
}

/** The payload for one error, or null for errors with nothing useful in them (cross-origin "Script error."). */
export function buildClientErrorPayload(
  error: unknown,
  opts: { kind: ClientErrorKind; boundary?: ClientErrorBoundary; origin?: string; pathname?: string },
): ClientErrorPayload | null {
  const e = error instanceof Error ? error : null;
  const rawMessage = e ? e.message : typeof error === "string" ? error : safeString(error);
  if (!e && (!rawMessage || rawMessage === "Script error.")) return null;
  const digest = typeof error === "object" && error !== null && "digest" in error ? String((error as { digest: unknown }).digest) : "";
  const L = CLIENT_ERROR_LIMITS;
  return {
    kind: opts.kind,
    name: sanitizeClientText(e?.name || "NonError", L.name).replace(/[^\w.$ -]/g, "") || "Error",
    message: sanitizeClientText(rawMessage, L.message, opts.origin),
    ...(e?.stack ? { stack: sanitizeClientText(e.stack, L.stack, opts.origin) } : {}),
    ...(/^[\w-]{1,100}$/.test(digest) ? { digest } : {}),
    ...(opts.pathname !== undefined ? { section: pathSection(opts.pathname) } : {}),
    ...(opts.boundary ? { boundary: opts.boundary } : {}),
  };
}

function safeString(value: unknown): string {
  try {
    return String(value);
  } catch {
    return "";
  }
}

const sent = new Set<string>();

/**
 * Sends one browser error to /api/client-errors. Never throws; duplicates and anything beyond
 * MAX_REPORTS per page load are dropped. `keepalive` lets a report made while leaving the page finish.
 */
export function reportClientError(error: unknown, opts: { kind: ClientErrorKind; boundary?: ClientErrorBoundary }) {
  try {
    if (typeof window === "undefined" || sent.size >= MAX_REPORTS) return;
    const payload = buildClientErrorPayload(error, { ...opts, origin: window.location.origin, pathname: window.location.pathname });
    if (!payload) return;
    const key = `${payload.name}|${payload.message}|${payload.digest ?? ""}|${(payload.stack ?? "").slice(0, 200)}`;
    if (sent.has(key)) return;
    sent.add(key);
    void fetch(CLIENT_ERRORS_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      credentials: "same-origin",
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Reporting must never break the page.
  }
}
