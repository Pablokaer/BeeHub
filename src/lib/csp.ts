import { createHash } from "node:crypto";
import { THEME_SCRIPT } from "@/components/shell/theme";
import { CHALLENGE_ORIGIN } from "./challenge";

/**
 * Content Security Policy for HTML pages, built per request by `src/proxy.ts`.
 *
 * Scripts: no 'unsafe-inline'. Next.js reads the nonce from this header and stamps it on its
 * inline bootstrap and RSC payload scripts. The theme script in the root layout is allowed by
 * its SHA-256 hash instead, so the root layout never has to read headers (it stays static), and
 * so is React's shell timing script (below).
 * 'self' still covers our own chunk files: the static shells Cache Components prerenders at
 * build time carry no nonce, so 'strict-dynamic' (which ignores 'self') is not used.
 *
 * Styles: `<style>` elements and stylesheets need 'self' or the nonce. Only the `style`
 * attribute keeps 'unsafe-inline' (style-src-attr): React renders dynamic style props
 * (cover focal points, match bars, per-project tints) as attributes in the server HTML, and
 * CSP has no way to allow a dynamic attribute other than 'unsafe-inline' (nonces never apply
 * to attributes; hashes need 'unsafe-hashes' and fixed values). Attribute styles can't run
 * script or use selectors, and url() loads still go through img-src/font-src.
 *
 * Bot challenge: with Cloudflare Turnstile on (`challenge`), its origin is allowed for scripts
 * (the widget loads api.js from there; a host source works next to the nonce because
 * 'strict-dynamic' is not used) and frames. It is the same on every page, because client-side
 * navigation keeps the policy of the first page loaded.
 */
const sha256Source = (script: string) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`;

export const THEME_SCRIPT_HASH = sha256Source(THEME_SCRIPT);

/**
 * React writes this inline script (`<script id="_R_">`) into every prerendered shell to time the
 * first paint. The shell is built without a request, so it has no nonce, and resuming the page
 * never writes it again, so it is allowed by hash. Copied verbatim from `shellTimeRuntimeScript`
 * in next/dist/compiled/react-dom(-experimental)/cjs/react-dom-server.node.production.js.
 * Re-check it on every Next.js/React upgrade: if it changes, the e2e CSP test reports it.
 */
export const REACT_SHELL_TIME_SCRIPT = "requestAnimationFrame(function(){$RT=performance.now()});";
export const REACT_SHELL_TIME_SCRIPT_HASH = sha256Source(REACT_SHELL_TIME_SCRIPT);

export function createNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

export function buildCsp(nonce: string, { isDev = false, challenge = false }: { isDev?: boolean; challenge?: boolean } = {}): string {
  const extra = challenge ? ` ${CHALLENGE_ORIGIN}` : "";
  return [
    "default-src 'self'",
    // Dev only: React uses eval to rebuild server error stacks in the browser.
    `script-src 'self' 'nonce-${nonce}' ${THEME_SCRIPT_HASH} ${REACT_SHELL_TIME_SCRIPT_HASH}${isDev ? " 'unsafe-eval'" : ""}${extra}`,
    // Dev only: the dev overlay and HMR inject <style> tags without the nonce.
    `style-src 'self' ${isDev ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
    // 'self' keeps what default-src allowed before the provider was added.
    ...(challenge ? [`frame-src 'self'${extra}`] : []),
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // Violations go to /api/csp-report: `report-to` names the Reporting-Endpoints entry (below),
    // `report-uri` is the fallback for browsers without the Reporting API (ignored when report-to works).
    `report-uri ${CSP_REPORT_PATH}`,
    `report-to ${CSP_REPORT_GROUP}`,
  ].join("; ");
}

/** Where browsers send CSP violation reports (src/app/api/csp-report/route.ts). */
export const CSP_REPORT_PATH = "/api/csp-report";
/** The Reporting-Endpoints name the policy's `report-to` refers to. */
export const CSP_REPORT_GROUP = "csp";
/**
 * The Reporting-Endpoints header sent with every page next to the policy. The URL is relative: the
 * browser resolves it against the page, so it always points at the origin that served the page.
 */
export const REPORTING_ENDPOINTS = `${CSP_REPORT_GROUP}="${CSP_REPORT_PATH}"`;

/**
 * `CSP_REPORT_ONLY=true` sends the policy as Content-Security-Policy-Report-Only, for a staged
 * rollout: violations show in the browser console without blocking anything, and either way the
 * browser reports them to /api/csp-report (logged and counted). Next.js reads the nonce from either
 * header.
 */
export function cspHeaderName(reportOnly = process.env.CSP_REPORT_ONLY === "true"): string {
  return reportOnly ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy";
}
