import "server-only";
import { NextResponse } from "next/server";
import { env } from "./env";
import { logger } from "./logger";
import { cspViolationsTotal } from "./observability/metrics";
import { clientIpFrom } from "./security/client-ip";
import { RATE_RULES, rateLimit, type RateRule } from "./security/rate-limit";

/**
 * Intake for Content Security Policy violation reports (POST /api/csp-report), so a report-only
 * rollout (CSP_REPORT_ONLY=true) and the enforced policy can be watched in production.
 *
 * Accepts both formats browsers send:
 * - the Reporting API (`report-to`): `application/reports+json`, an array of `{ type: "csp-violation", body }`;
 * - the legacy `report-uri`: `application/csp-report`, a single `{ "csp-report": { ... } }`.
 *
 * Reports are unauthenticated and attacker-controlled, so the endpoint is bounded (body size, reports
 * per request, a rate limit per client address) and keeps only a scrubbed summary: the directive, the
 * blocked host (never the full URL, which can carry tokens or personal data), the route pattern of the
 * page (ids and handles replaced by `:param`) and the disposition. Each one is logged as `csp.violation`
 * and counted in `beehub_csp_violations_total{directive,disposition}`; no sample, source file or
 * document URL is kept. There is no same-origin check: the endpoint reads no cookie and changes nothing
 * but a log line and a counter, and browsers may send reports without an Origin.
 */

/** Largest accepted body. A report is well under 2 KB; the Reporting API may batch a few. */
export const CSP_REPORT_MAX_BYTES = 16 * 1024;
/** Reports summarized per request; the rest of a batch is ignored. */
export const CSP_REPORTS_PER_REQUEST = 10;

const CONTENT_TYPES = new Set(["application/reports+json", "application/csp-report", "application/json"]);

/** Every directive a violation can name; anything else is counted as `other` (keeps metric labels bounded). */
const DIRECTIVES = new Set([
  "default-src", "script-src", "script-src-elem", "script-src-attr", "style-src", "style-src-elem", "style-src-attr",
  "img-src", "font-src", "connect-src", "media-src", "object-src", "frame-src", "child-src", "worker-src",
  "manifest-src", "prefetch-src", "base-uri", "form-action", "frame-ancestors", "navigate-to",
  "require-trusted-types-for", "trusted-types", "sandbox", "upgrade-insecure-requests", "fenced-frame-src", "webrtc",
]);

/** Values browsers use for `blockedURL` when the violation is not a fetch. */
const BLOCKED_KEYWORDS = new Set(["inline", "eval", "wasm-eval", "trusted-types-policy", "trusted-types-sink", "self", "data", "blob"]);

/**
 * Static path segments of the app's pages (src/app, without route groups and dynamic segments). Any
 * other segment is an id, slug or handle and becomes `:param`. tests/unit/csp-report.test.ts fails
 * when a page adds a static segment missing here.
 */
export const STATIC_SEGMENTS = new Set([
  "admin", "analytics", "applications", "contact", "recovery", "support", "blocked", "confirm-email-change", "connections", "data", "dev", "discover",
  "appeal", "e2e-auth-error", "e2e-error", "edit", "funnel", "staff",
  "feed", "forgot-password", "gallery", "invitations", "login", "mailbox", "manage", "members", "messages",
  "moderation", "my-projects", "network", "new", "notifications", "o", "opportunities", "orgs", "p", "partners", "posts",
  "privacy", "profile", "projects", "received", "requests", "reset-password", "restore-account", "revert-email-change",
  "saved", "security", "settings", "signup", "tags", "team", "terms", "two-factor", "u", "unsubscribe", "verify", "verify-email",
  // File-based metadata routes (robots.ts, sitemap.ts, manifest.ts, opengraph-image / twitter-image).
  "manifest.webmanifest", "opengraph-image", "robots.txt", "sitemap.xml", "twitter-image",
]);

export type CspViolation = { directive: string; blockedHost: string; route: string; disposition: "enforce" | "report" };

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The directive name only (legacy `violated-directive` carries its whole value), from a known list. */
export function directiveOf(raw: string): string {
  const name = raw.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  return DIRECTIVES.has(name) ? name : "other";
}

/** The host of a blocked URL, a keyword such as `inline` or `eval`, or the scheme of a non-network URL. */
export function blockedHostOf(raw: string): string {
  const v = raw.trim().toLowerCase();
  if (!v) return "unknown";
  if (BLOCKED_KEYWORDS.has(v)) return v;
  try {
    const url = new URL(v);
    if (["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return url.hostname.slice(0, 253) || "unknown";
    return url.protocol.slice(0, -1).replace(/[^a-z0-9+.-]/g, "").slice(0, 40) || "other";
  } catch {
    return "other";
  }
}

/** The page's path with every segment that is not a static route segment replaced by `:param`. */
export function routePatternOf(documentUrl: string): string {
  let pathname: string;
  try {
    pathname = new URL(documentUrl).pathname;
  } catch {
    return "unknown";
  }
  const segments = pathname.split("/").filter(Boolean).slice(0, 8);
  return "/" + segments.map((s) => (STATIC_SEGMENTS.has(s.toLowerCase()) ? s.toLowerCase() : ":param")).join("/");
}

function summarize(body: Record<string, unknown>): CspViolation {
  return {
    directive: directiveOf(str(body.effectiveDirective) || str(body["effective-directive"]) || str(body["violated-directive"])),
    blockedHost: blockedHostOf(str(body.blockedURL) || str(body["blocked-uri"])),
    route: routePatternOf(str(body.documentURL) || str(body["document-uri"])),
    disposition: str(body.disposition) === "report" ? "report" : "enforce",
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The violations in a parsed report body, in either format, at most CSP_REPORTS_PER_REQUEST. */
export function parseCspReports(json: unknown): CspViolation[] {
  const bodies: Record<string, unknown>[] = [];
  if (Array.isArray(json)) {
    for (const r of json) if (isObject(r) && r.type === "csp-violation" && isObject(r.body)) bodies.push(r.body);
  } else if (isObject(json) && isObject(json["csp-report"])) {
    bodies.push(json["csp-report"]);
  }
  return bodies.slice(0, CSP_REPORTS_PER_REQUEST).map(summarize);
}

/** Reads at most `max` bytes of the body; null when it is longer. */
async function readBounded(req: Request, max: number): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const fail = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status });

export type CspReportLimits = { perClient: RateRule; global: RateRule };

/** Handles one report request (run inside handleApi: a RateLimitError becomes a 429). */
export async function receiveCspReport(
  req: Request,
  limits: CspReportLimits = { perClient: RATE_RULES.cspReport, global: RATE_RULES.cspReportGlobal },
): Promise<Response> {
  const type = ((req.headers.get("content-type") ?? "").split(";")[0] ?? "").trim().toLowerCase();
  if (!CONTENT_TYPES.has(type)) return fail(415, "UNSUPPORTED_MEDIA_TYPE", "Expected a CSP report.");
  const declared = Number(req.headers.get("content-length"));
  if (declared > CSP_REPORT_MAX_BYTES) return fail(413, "PAYLOAD_TOO_LARGE", "Report too large.");

  // Rate limit before reading the body. Without a trusted proxy the client address is unknown: one site-wide bucket.
  const ip = clientIpFrom(req.headers.get("x-forwarded-for"), env().TRUSTED_PROXY_HOPS);
  if (ip) await rateLimit("cspReport", ip, limits.perClient);
  else await rateLimit("cspReportGlobal", "all", limits.global);

  const text = await readBounded(req, CSP_REPORT_MAX_BYTES);
  if (text === null) return fail(413, "PAYLOAD_TOO_LARGE", "Report too large.");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return fail(400, "INVALID", "Body must be JSON.");
  }

  for (const v of parseCspReports(json)) {
    logger.warn("csp.violation", v);
    cspViolationsTotal.inc({ directive: v.directive, disposition: v.disposition });
  }
  return new Response(null, { status: 204 });
}
